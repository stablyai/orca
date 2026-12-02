import {
  readRawTextFile,
  writeTextAtomicallyAsync
} from '../../../filesystem/atomic-text-write-async'
import { assertWslUncPathRunning } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { ConcurrentFileEditError } from '../../../filesystem/concurrent-file-edit-guard'
import {
  assertLoadableHookTrustConfig,
  parseHookTrustSnapshot,
  stripLeadingBom
} from './config-toml-trust'
import {
  getLockedCodexTrustConfigPath,
  runExclusivelyForCodexTrustConfig
} from './codex-trust-config-mutation-queue'

export async function readCodexHookTrustSnapshot(configPath: string) {
  const target = getLockedCodexTrustConfigPath(configPath)
  return parseHookTrustSnapshot(stripLeadingBom((await readRawTextFile(target)) ?? ''))
}

/** Retry an edit against fresh bytes after a concurrent save. */
export function editCodexHookTrust(
  configPath: string,
  missing: 'skip' | 'seed',
  update: (content: string) => string
): Promise<void> {
  return editCodexConfigToml(configPath, (raw) => {
    if (raw === null && missing === 'skip') {
      return raw
    }
    const content = stripLeadingBom(raw ?? '')
    const next = update(content)
    if (next === content) {
      return raw
    }
    assertLoadableHookTrustConfig(configPath, content, next)
    return next
  })
}

export function editCodexConfigToml(
  configPath: string,
  update: (raw: string | null) => string | null,
  options?: { backup?: boolean; mode?: number }
): Promise<void> {
  return runExclusivelyForCodexTrustConfig(configPath, async (writePath) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await assertWslUncPathRunning(writePath)
      const raw = await readRawTextFile(writePath)
      const next = update(raw)
      if (next === null || next === raw) {
        return
      }
      try {
        await writeTextAtomicallyAsync(writePath, next, {
          ...options,
          expectedRaw: raw,
          expectedWritePath: writePath,
          beforePublish: () => assertWslUncPathRunning(writePath)
        })
        return
      } catch (error) {
        if (!(error instanceof ConcurrentFileEditError)) {
          throw error
        }
      }
    }
    throw new ConcurrentFileEditError(configPath)
  })
}
