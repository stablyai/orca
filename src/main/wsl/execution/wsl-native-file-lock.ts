import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  ORCAD_TEMPLATE_MANIFEST_FILENAME,
  ORCAD_TEMPLATE_TARGETS_DIR
} from '../../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { probeLinuxLibc } from '../../node-runtime/linux-libc-probe'
import { getOrcadTemplateCandidates } from '../../orcad/artifact-slots/orcad-artifact-materializer'
import {
  isStandaloneBunTemplateManifest,
  OrcadTemplateManifestSchema,
  resolveManifestTarget
} from '../../orcad/artifact-slots/orcad-template-manifest'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot
} from '../../worker-threads/worker-thread-entry-path'
import type { WslRuntimeCommand } from './wsl-pinned-runtime'

export type WslLinuxTarget =
  | 'linux-x64-glibc'
  | 'linux-arm64-glibc'
  | 'linux-x64-musl'
  | 'linux-arm64-musl'
export type ResolvedWslFileLockBinary = {
  path: string
  sha256: string
  source: 'env' | 'orcad-template' | 'orcad-prebuilds'
}
export type ResolveWslFileLockOptions = {
  templateCandidates?: readonly string[]
  prebuildsCandidates?: readonly string[]
  envOverride?: string
}

const SHA256_RE = /^[a-f0-9]{64}$/u
const hashReg = (p: string): Promise<string | null> =>
  lstat(p)
    .then((i) =>
      i.isFile() && !i.isSymbolicLink()
        ? readFile(p).then((b) => createHash('sha256').update(b).digest('hex'))
        : null
    )
    .catch(() => null)
const readJson = async (p: string): Promise<unknown> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(p, 'utf8'))
    return parsed
  } catch {
    return null
  }
}
const ownProp = (obj: unknown, key: string): unknown =>
  obj && typeof obj === 'object' && Object.hasOwn(obj, key)
    ? Object.getOwnPropertyDescriptor(obj, key)?.value
    : undefined

/** Resolves a SHA-256-verified Linux `journal-file-lock` binary for a WSL guest; fails closed. */
export async function resolveWslNativeFileLockHostBinary(
  target: WslLinuxTarget,
  options: ResolveWslFileLockOptions = {}
): Promise<ResolvedWslFileLockBinary | null> {
  const env = options.envOverride ?? process.env.ORCA_WSL_FILE_LOCK_BIN
  if (env) {
    const sha256 = isAbsolute(env) ? await hashReg(env) : null
    return sha256 ? { path: env, sha256, source: 'env' } : null
  }
  const layout = currentWorkerEntryLayout(__dirname)
  const root = layout.isPackaged ? null : resolveDevCheckoutRoot(layout)
  const fallbackTemplates = [
    ...(process.env.ORCA_ORCAD_TEMPLATE_PATH ? [process.env.ORCA_ORCAD_TEMPLATE_PATH] : []),
    ...(process.resourcesPath ? [join(process.resourcesPath, 'orcad-template')] : []),
    ...(root ? [join(root, 'out/orcad-template'), join(root, 'resources/orcad-template')] : [])
  ]
  const templates =
    options.templateCandidates ??
    (hasAppEnvironment() ? getOrcadTemplateCandidates() : [...new Set(fallbackTemplates)])
  for (const dir of templates) {
    const parsed = OrcadTemplateManifestSchema.safeParse(
      await readJson(join(dir, ORCAD_TEMPLATE_MANIFEST_FILENAME))
    )
    if (!parsed.success) {
      continue
    }
    const resolved = resolveManifestTarget(parsed.data, target)
    const entry = Object.hasOwn(parsed.data.targets, resolved)
      ? parsed.data.targets[resolved]
      : null
    const rel = isStandaloneBunTemplateManifest(parsed.data)
      ? 'bin/journal-file-lock'
      : 'node_modules/node-pty/build/Release/journal-file-lock'
    const want = entry && Object.hasOwn(entry.files, rel) ? entry.files[rel] : null
    if (!want) {
      continue
    }
    const path = join(dir, ORCAD_TEMPLATE_TARGETS_DIR, resolved, ...rel.split('/'))
    return (await hashReg(path)) === want ? { path, sha256: want, source: 'orcad-template' } : null
  }
  for (const dir of options.prebuildsCandidates ??
    (root ? [join(root, 'out/orcad-prebuilds')] : [])) {
    const raw = await readJson(join(dir, 'manifest.json'))
    const want = ownProp(
      ownProp(ownProp(ownProp(raw, 'slots'), target), 'files'),
      'journal-file-lock'
    )
    const path = join(dir, target, 'journal-file-lock')
    if (typeof want === 'string' && SHA256_RE.test(want) && (await hashReg(path)) === want) {
      return { path, sha256: want, source: 'orcad-prebuilds' }
    }
  }
  return null
}

const STAGE_SCRIPT = [
  'set -eu; umask 077; src="$1"; dest="$2"; want="$3"; dir="${dest%/*}"',
  'ok_sha() { ! command -v sha256sum >/dev/null 2>&1 || [ "$(sha256sum "$1" | awk \'{print $1}\')" = "$2" ]; }',
  'if [ -f "$dest" ] && [ ! -L "$dest" ] && [ -x "$dest" ] && ok_sha "$dest" "$want"; then printf ok; exit 0; fi',
  'mkdir -p -- "$dir" && chmod 0700 -- "$dir"; tmp="$dir/.stage.$$.tmp"; trap \'rm -f -- "$tmp"\' EXIT',
  'cp -- "$src" "$tmp" && chmod 0700 -- "$tmp" && ok_sha "$tmp" "$want" && mv -f -- "$tmp" "$dest" && printf ok'
].join('\n')

/** Stages the matching Linux `journal-file-lock` binary privately under `${HOME}/.cache/orca/...`. */
export async function ensureWslNativeFileLock(
  run: WslRuntimeCommand,
  options: ResolveWslFileLockOptions = {}
): Promise<string | null> {
  const arch = await run({ program: 'uname', args: ['-m'], loginPath: 'none' })
  const probed =
    arch === 'x86_64' || arch === 'aarch64' || arch === 'arm64'
      ? await probeLinuxLibc((s) => run({ script: s, loginPath: 'none' })).catch(() => null)
      : null
  const home = probed ? await run({ script: 'printf %s "$HOME"', loginPath: 'none' }) : ''
  const target: WslLinuxTarget | null =
    probed && home.startsWith('/')
      ? `linux-${arch === 'x86_64' ? 'x64' : 'arm64'}-${probed.libc}`
      : null
  const bin = target ? await resolveWslNativeFileLockHostBinary(target, options) : null
  if (!bin) {
    return null
  }
  const src = await run({ program: 'wslpath', args: ['-a', '-u', bin.path], loginPath: 'none' })
  const dest = `${home}/.cache/orca/native-tools/journal-file-lock-${bin.sha256.slice(0, 16)}/journal-file-lock`
  const staged = await run(
    { script: STAGE_SCRIPT, args: [src, dest, bin.sha256], loginPath: 'none' },
    30_000
  )
  return staged === 'ok' ? dest : null
}
