import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import path from 'node:path'
import { buildPosixFallbackPathPrelude } from '../../../shared/shell/command-resolution/posix-version-manager-bin-dirs'
import { buildPosixCommandPathLookupScript } from '../../../shared/shell/command-resolution/posix-command-path-lookup'
import { toLinuxPath } from '../../../shared/file-access/wsl-paths'
import type { ShimProbeRunner } from '../../../shared/shell/command-resolution/version-manager-shims'
import { runWslProcess } from '../../wsl/execution/wsl-runner'

const WSL_AGENT_DETECTION_TIMEOUT_MS = 10000
const WSL_AGENT_DETECTION_PREFIX = '__ORCA_AGENT_PATH__'
const WSL_AGENT_ENV_PREFIX = '__ORCA_AGENT_ENV__'

export type WslPreflightTarget = {
  distro?: string
}

export async function detectWslCommandsOnPath(
  wslTarget: WslPreflightTarget,
  commands: readonly string[],
  options: { cwd?: string } = {}
): Promise<Set<string>> {
  const uniqueCommands = [...new Set(commands.filter(Boolean))]
  if (uniqueCommands.length === 0) {
    return new Set()
  }

  const commandList = uniqueCommands.map(quotePosixShell).join(' ')
  const lookupScript = buildPosixCommandPathLookupScript(
    { kind: 'shell-variable', name: 'cmd' },
    // Skip Windows mounts while walking so an interop binary cannot hide a later guest install (#9725).
    { skipWindowsMountDirs: true, collectAll: true }
  )
  const shims = await import('../../../shared/shell/command-resolution/version-manager-shims.js')
  const envEmitLines = shims.SHIM_ENV_KEYS.map(
    (key) => `[ -n "\$${key}" ] && printf '${WSL_AGENT_ENV_PREFIX}${key}=%s\\n' "\$${key}"`
  )
  // Newlines keep the loop valid in every POSIX shell used here.
  const script = [
    // Reuse the common version-manager fallback and executable lookup, including directory rejection.
    buildPosixFallbackPathPrelude(),
    ...envEmitLines,
    `for cmd in ${commandList}; do`,
    lookupScript,
    'if [ -n "$resolved" ]; then',
    `printf '%s\\n' "$resolved" | while IFS= read -r _p; do [ -n "$_p" ] && printf '${WSL_AGENT_DETECTION_PREFIX}%s\\t%s\\n' "$cmd" "$_p"; done`,
    'fi',
    'done'
  ].join('\n')

  const runWsl = (payload: string, timeoutMs: number, cwd?: string) =>
    runWslProcess({
      distro: wslTarget.distro,
      loginPath: 'preferred',
      cwd,
      script: payload,
      shell: 'sh',
      timeoutMs
    })

  try {
    // Use cached login PATH without shell startup banners.
    const result = await runWsl(script, WSL_AGENT_DETECTION_TIMEOUT_MS)
    // Timeout/nonzero results may contain partial stdout, not a complete inventory.
    if (result.timedOut || result.code !== 0) {
      return new Set()
    }
    const { pairs, guestEnv } = parseWslDetectedCommands(result.stdout)
    const guestPath = options.cwd ? toLinuxPath(options.cwd) : ''
    const cwd = guestPath && path.posix.isAbsolute(guestPath) ? guestPath : (guestEnv.HOME ?? '/')
    const roots = shims.getVersionManagerShimRoots('linux', guestEnv, guestEnv.HOME ?? '')
    const rootByDir = new Map(roots.map((r) => [r.key, r]))
    const queries = new Map<string, readonly string[]>()
    const realCommands = new Set<string>()
    for (const [cmd, paths] of pairs) {
      const hasReal = paths.some(
        (p) => !rootByDir.has(path.posix.normalize(path.posix.dirname(p)).replace(/(?<!^)\/+$/, ''))
      )
      if (hasReal) {
        realCommands.add(cmd)
        continue
      }
      for (const p of paths) {
        const root = rootByDir.get(
          path.posix.normalize(path.posix.dirname(p)).replace(/(?<!^)\/+$/, '')
        )
        if (!root || root.manager === 'proto') {
          continue
        }
        if (root.manager === 'mise') {
          queries.set('mise\0bin-paths\0--bin-names', ['mise', 'bin-paths', '--bin-names'])
          queries.set('mise\0settings\0get\0shims.fallback_to_installed', [
            'mise',
            'settings',
            'get',
            'shims.fallback_to_installed'
          ])
        } else {
          const name = path.posix.basename(p)
          queries.set(`${root.manager}\0which\0${name}`, [root.manager, 'which', name])
        }
      }
    }
    if (queries.size === 0) {
      return new Set(pairs.keys())
    }
    // Spawn the batch only when a shim check misses its cache; one call answers every query.
    let batch: ReturnType<typeof runWslBatchedShimQueries> | undefined
    const empty = { code: 1, stdout: '', stderr: '', timedOut: false }
    const runner: ShimProbeRunner = shims.batchShimRunner(async (s) => {
      batch ??= runWslBatchedShimQueries(
        (payload, timeoutMs) => runWsl(payload, timeoutMs, cwd),
        queries,
        shims.NO_SHIM_AUTO_INSTALL_ENV
      )
      return (await batch).get(`${s.program}\0${s.args.join('\0')}`) ?? empty
    })
    const hostKey = `wsl:${wslTarget.distro ?? ''}`
    const opts = {
      platform: 'linux' as const,
      env: guestEnv,
      homePath: guestEnv.HOME,
      cwd,
      hostKey,
      skipLocalFsInspection: true,
      runner
    }
    const active = await Promise.all(
      [...pairs].map(async ([c, paths]) => {
        if (realCommands.has(c)) {
          return c
        }
        for (const p of paths) {
          if (await shims.isActiveVersionManagerShimCandidate(p, opts)) {
            return c
          }
        }
        return ''
      })
    )
    return new Set(active.filter(Boolean))
  } catch {
    return new Set()
  }
}

async function runWslBatchedShimQueries(
  runWsl: (script: string, timeoutMs: number) => ReturnType<typeof runWslProcess>,
  queries: ReadonlyMap<string, readonly string[]>,
  noAutoInstallEnv: Readonly<Record<string, string>>
) {
  const results = new Map<string, Awaited<ReturnType<ShimProbeRunner>>>()
  const keys = [...queries.keys()]
  const envLines = Object.entries(noAutoInstallEnv).map(
    ([k, v]) => `export ${k}=${quotePosixShell(v)}`
  )
  const queryLines = [...queries.values()].map((argv, i) => {
    const q = quotePosixShell(argv[0])
    const cmd = argv.map(quotePosixShell).join(' ')
    // Keep stderr apart so manager warnings never corrupt parsed stdout.
    return `_e=''; if command -v ${q} >/dev/null 2>&1; then _t=$(mktemp); _o=$(${cmd} 2>"$_t"); _r=$?; _e=$(cat "$_t"); rm -f "$_t"; else _o=__ORCA_MGR_MISSING__; _r=127; fi\nprintf '__ORCA_SHIM_RES__${i}\\t%s\\t%s\\t%s\\n' "$_r" "$(printf '%s' "$_o" | tr '\\n\\r\\t' '\\037  ')" "$(printf '%s' "$_e" | tr '\\n\\r\\t' '\\037  ')"`
  })
  const script = [buildPosixFallbackPathPrelude(), ...envLines, ...queryLines].join('\n')
  const res = await runWsl(script, 3500).catch(() => null)
  for (const line of res && !res.timedOut ? res.stdout.split(/\r?\n/) : []) {
    if (!line.startsWith('__ORCA_SHIM_RES__')) {
      continue
    }
    const [idx, rc, out = '', err = ''] = line.slice('__ORCA_SHIM_RES__'.length).split('\t')
    const key = keys[Number(idx)]
    if (key) {
      const text = out.replaceAll('\x1f', '\n')
      const miss = text.trim() === '__ORCA_MGR_MISSING__'
      results.set(key, {
        code: miss ? 1 : Number(rc),
        stdout: miss ? '' : text,
        stderr: err.replaceAll('\x1f', '\n'),
        timedOut: false
      })
    }
  }
  return results
}

function parseWslDetectedCommands(stdout: string) {
  const pairs = new Map<string, string[]>()
  const guestEnv: Record<string, string> = {}
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.startsWith(WSL_AGENT_ENV_PREFIX)) {
      const payload = line.slice(WSL_AGENT_ENV_PREFIX.length)
      const eq = payload.indexOf('=')
      if (eq > 0) {
        guestEnv[payload.slice(0, eq)] = payload.slice(eq + 1)
      }
      continue
    }
    if (!line.startsWith(WSL_AGENT_DETECTION_PREFIX)) {
      continue
    }
    const payload = line.slice(WSL_AGENT_DETECTION_PREFIX.length)
    const separatorIndex = payload.indexOf('\t')
    if (separatorIndex <= 0) {
      continue
    }
    const command = payload.slice(0, separatorIndex)
    const resolvedPath = payload.slice(separatorIndex + 1)
    // Guest executables resolve to POSIX-absolute paths; reject Windows-style output.
    if (path.posix.isAbsolute(resolvedPath)) {
      const existing = pairs.get(command)
      if (existing) {
        existing.push(resolvedPath)
      } else {
        pairs.set(command, [resolvedPath])
      }
    }
  }
  return { pairs, guestEnv }
}
