import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const MAX_TAR_ENTRIES = 1_500
const TAR_LIST_TIMEOUT_MS = 2_000
const TAR_LIST_MAX_BUFFER = 1024 * 1024

const TAR_VALUE_OPTS = new Set(
  '-f --file -C --directory -T --files-from -X --exclude-from --exclude -I --use-compress-program -b --blocking-factor --strip-components --strip --transform --xform --to-command -s'.split(
    ' '
  )
)
const TAR_INDETERMINABLE_LONG = new Set(
  '--transform --xform --files-from --absolute-names --one-top-level --wildcards --wildcards-match-slash --to-command'.split(
    ' '
  )
)
const TAR_INDETERMINABLE_VALUE_LONG = new Set(
  '--transform --xform --files-from --to-command'.split(' ')
)

export type TarExtractOperand = { target: string; allowMissing: boolean; denyReason?: string }

const applyTarDir = (baseDir: string | undefined, next: string): string =>
  !next ? (baseDir ?? '') : path.isAbsolute(next) || !baseDir ? next : path.join(baseDir, next)

const resolveTarOperand = (tarDir: string | undefined, operand: string): string =>
  !tarDir || path.isAbsolute(operand) ? operand : path.join(tarDir, operand)

const normMember = (p: string): string =>
  p
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/\/+$/, '')

const denyTar = (target: string, denyReason: string): TarExtractOperand[] => [
  { target, allowMissing: false, denyReason }
]

function listTarArchiveEntriesSync(archiveAbs: string): string[] | null {
  let fd: number | undefined
  try {
    fd = fs.openSync(archiveAbs, 'r')
    if (!fs.fstatSync(fd).isFile()) {
      return null
    }
    const stdout = execFileSync('tar', ['-tf', '-'], {
      stdio: [fd, 'pipe', 'ignore'],
      timeout: TAR_LIST_TIMEOUT_MS,
      maxBuffer: TAR_LIST_MAX_BUFFER,
      encoding: 'utf8'
    })
    return stdout
      .split(/\r?\n/)
      .map((line) => line.replace(/\r$/, ''))
      .filter(Boolean)
  } catch {
    return null
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {}
    }
  }
}

function resolveTarExtractOperands(args: {
  archive: string | undefined
  tarDir: string | undefined
  stripComponents: number
  indeterminable: boolean
  selections: readonly { member: string; dir: string | undefined }[]
  cwd: string | undefined
}): TarExtractOperand[] {
  const { archive, tarDir, stripComponents, indeterminable, selections, cwd } = args
  if (indeterminable) {
    return denyTar(
      tarDir || '.',
      'Blocked by Orca File Protection: tar extraction uses options whose output paths cannot be determined.'
    )
  }
  if (!archive || archive === '-') {
    return denyTar(
      tarDir || '.',
      'Blocked by Orca File Protection: tar extraction archive could not be enumerated.'
    )
  }
  if (!path.isAbsolute(archive) && !cwd) {
    return denyTar(
      archive,
      'Blocked by Orca File Protection: tar extraction archive cannot be verified because working directory is unknown.'
    )
  }
  const archiveAbs = path.isAbsolute(archive) ? path.resolve(archive) : path.resolve(cwd!, archive)
  const entries = listTarArchiveEntriesSync(archiveAbs)
  if (!entries) {
    return denyTar(archive, 'Blocked by Orca File Protection: tar archive could not be inspected.')
  }
  if (entries.length > MAX_TAR_ENTRIES) {
    return denyTar(
      archive,
      `Blocked by Orca File Protection: tar archive exceeds the ${MAX_TAR_ENTRIES}-entry inspection limit.`
    )
  }

  const normalizedSelections = selections.map((s) => ({
    norm: normMember(s.member),
    dir: s.dir,
    matched: false
  }))
  const out: TarExtractOperand[] = []
  const seen = new Set<string>()

  for (const entry of entries) {
    const normEntry = normMember(entry)
    let dirs: (string | undefined)[] = [tarDir]
    if (normalizedSelections.length > 0) {
      const hits = normalizedSelections.filter(
        (s) => s.norm === '' || normEntry === s.norm || normEntry.startsWith(`${s.norm}/`)
      )
      if (hits.length === 0) {
        continue
      }
      for (const h of hits) {
        h.matched = true
      }
      dirs = hits.map((h) => h.dir)
    }
    const posixEntry = entry.replace(/\\/g, '/')
    if (
      posixEntry.startsWith('/') ||
      /^[A-Za-z]:\//.test(posixEntry) ||
      posixEntry.split('/').includes('..')
    ) {
      return denyTar(
        entry,
        `Blocked by Orca File Protection: tar archive contains unsafe path "${entry}".`
      )
    }
    const parts = normEntry.split('/').filter(Boolean)
    if (parts.length === 0 || (stripComponents > 0 && parts.length <= stripComponents)) {
      continue
    }
    const outRel = (stripComponents > 0 ? parts.slice(stripComponents) : parts).join('/')
    for (const dir of dirs) {
      const target = resolveTarOperand(dir, outRel)
      if (!seen.has(target)) {
        seen.add(target)
        out.push({ target, allowMissing: true })
      }
    }
  }

  const unmatched = normalizedSelections.find((s) => !s.matched)
  if (unmatched) {
    return denyTar(
      unmatched.norm || '.',
      `Blocked by Orca File Protection: tar extraction member "${unmatched.norm || '.'}" could not be verified in archive.`
    )
  }
  return out
}

export function extractTarOperands(
  tokens: readonly string[],
  cmdIdx: number,
  cwd?: string
): TarExtractOperand[] {
  const selections: { member: string; dir: string | undefined }[] = []
  let afterDoubleDash = false
  let tarMode: 'create' | 'extract' | 'other' = 'other'
  let tarDir: string | undefined
  let tarArchive: string | undefined
  let tarStrip = 0
  let tarIndeterminable = false

  const recordDir = (dir: string | undefined): void => {
    tarDir = dir ? applyTarDir(tarDir, dir) : tarDir
  }
  const recordStrip = (raw: string | undefined): void => {
    if (raw !== undefined && /^\d+$/.test(raw)) {
      tarStrip = Number(raw)
    } else {
      tarIndeterminable = true
    }
  }

  for (let i = cmdIdx + 1; i < tokens.length; i += 1) {
    const tok = tokens[i]!
    if (/^(?:[0-9]*>>?|<|&>>?)$/.test(tok)) {
      i += 1
      continue
    }
    if (/^(?:[0-9]*>>?|<|&>>?)/.test(tok)) {
      continue
    }
    if (!afterDoubleDash && tok === '--') {
      afterDoubleDash = true
      continue
    }
    if (!afterDoubleDash && i === cmdIdx + 1 && !tok.startsWith('-') && /^[a-zA-Z]+$/.test(tok)) {
      if (/[cru]/.test(tok)) {
        tarMode = 'create'
      } else if (tok.includes('x')) {
        tarMode = 'extract'
      }
      for (const ch of tok) {
        if (ch === 'f' && i + 1 < tokens.length) {
          tarArchive = tokens[++i]
        } else if (ch === 'C' && i + 1 < tokens.length) {
          recordDir(tokens[++i])
        } else if (ch === 'T' || ch === 's') {
          tarIndeterminable = true
          if (i + 1 < tokens.length) {
            i += 1
          }
        } else if (ch === 'P') {
          tarIndeterminable = true
        }
      }
      continue
    }
    if (!afterDoubleDash && tok.startsWith('-') && tok !== '-') {
      const eqIdx = tok.indexOf('=')
      const optName = eqIdx === -1 ? tok : tok.slice(0, eqIdx)
      const optVal = eqIdx === -1 ? undefined : tok.slice(eqIdx + 1)
      if (optName === '--create' || optName === '--append' || optName === '--update') {
        tarMode = 'create'
      } else if (optName === '--extract' || optName === '--get') {
        tarMode = 'extract'
      } else if (optName === '-C' || optName === '--directory') {
        recordDir(optVal ?? tokens[++i])
      } else if (optName === '-f' || optName === '--file') {
        tarArchive = optVal ?? tokens[++i]
      } else if (optName === '--strip-components' || optName === '--strip') {
        recordStrip(optVal ?? tokens[++i])
      } else if (TAR_INDETERMINABLE_LONG.has(optName)) {
        tarIndeterminable = true
        if (eqIdx === -1 && TAR_INDETERMINABLE_VALUE_LONG.has(optName)) {
          i += 1
        }
      } else if (!tok.startsWith('--')) {
        const flags = tok.slice(1)
        for (let fi = 0; fi < flags.length; fi += 1) {
          const fc = flags[fi]!
          const rest = flags.slice(fi + 1)
          if (fc === 'c' || fc === 'r' || fc === 'u') {
            tarMode = 'create'
          } else if (fc === 'x') {
            tarMode = 'extract'
          } else if (fc === 'C') {
            recordDir(rest || tokens[++i])
            break
          } else if (fc === 'f') {
            tarArchive = rest || tokens[++i]
            break
          } else if (fc === 'T' || fc === 's') {
            tarIndeterminable = true
            if (!rest) {
              i += 1
            }
            break
          } else if (fc === 'P') {
            tarIndeterminable = true
          } else if (fc === 'X' || fc === 'I' || fc === 'b') {
            if (!rest) {
              i += 1
            }
            break
          }
        }
      } else if (eqIdx === -1 && TAR_VALUE_OPTS.has(tok)) {
        i += 1
      }
      continue
    }
    if (/[*?[\]]/.test(tok)) {
      tarIndeterminable = true
    }
    selections.push({ member: tok, dir: tarDir })
  }

  if (tarMode === 'extract') {
    return resolveTarExtractOperands({
      archive: tarArchive,
      tarDir,
      stripComponents: tarStrip,
      indeterminable: tarIndeterminable,
      selections,
      cwd
    })
  }
  return selections.map((s) => ({
    target: resolveTarOperand(s.dir, s.member),
    allowMissing: false
  }))
}
