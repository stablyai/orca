import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { withFileContentObservation } from '../../../filesystem/file-content-observation'
import {
  readCodexLaunchPreparationInputs,
  type CodexLaunchPreparationScope
} from './codex-launch-preparation-inputs'

type CacheEntry = { digest: string; inputs: string; status: AgentHookInstallStatus }
const CACHE_CAP = 32

export class CodexLaunchPreparationCache {
  private readonly entries = new Map<string, CacheEntry>()
  private readonly mirrors = new Map<string, CacheEntry>()

  clear(): void {
    this.entries.clear()
    this.mirrors.clear()
  }
  delete(key: string): void {
    this.entries.delete(key)
  }
  private set(bucket: Map<string, CacheEntry>, key: string, entry: CacheEntry): void {
    bucket.delete(key)
    bucket.set(key, entry)
    if (bucket.size > CACHE_CAP) {
      bucket.delete(bucket.keys().next().value!)
    }
  }
  async matches(home: string, keys: [string, CodexLaunchPreparationScope][]): Promise<boolean> {
    for (const [key, scope] of keys) {
      const bucket = scope === 'mirror' ? this.mirrors : this.entries
      if (bucket.has(key)) {
        const inputs = await readCodexLaunchPreparationInputs(home, scope)
        if (inputs && bucket.get(key)?.inputs === inputs.digest) {
          return true
        }
      }
    }
    return false
  }
  async reuse(
    key: string,
    homePath: string,
    context: string,
    readContext: () => string | null,
    run: (onComplete?: () => void) => Promise<AgentHookInstallStatus>,
    scope: CodexLaunchPreparationScope = 'install'
  ): Promise<AgentHookInstallStatus> {
    const bucket = scope === 'mirror' ? this.mirrors : this.entries
    const before = await readCodexLaunchPreparationInputs(homePath, scope)
    if (readContext() !== context) {
      bucket.delete(key)
      return run()
    }
    const digest = before ? `${context}\0${before.digest}` : null
    const previous = bucket.get(key)
    if (digest !== null && previous?.digest === digest) {
      return { ...previous.status }
    }
    bucket.delete(key)
    if (!before) {
      return run()
    }
    let complete = false
    const result = await withFileContentObservation(
      before.files,
      before.paths,
      async (isStillValid) => {
        const status = await run(() => {
          complete = true
        })
        // This read also validates the last exact publications against the observation scope.
        const stable =
          complete &&
          isStillValid() &&
          (await readCodexLaunchPreparationInputs(homePath, scope, isStillValid))?.digest ===
            before.digest &&
          readContext() === context
        return { status, stable }
      }
    )
    if (complete && result.matches && result.value.stable && digest !== null) {
      this.set(bucket, key, {
        digest,
        inputs: before.digest,
        status: { ...result.value.status }
      })
    }
    return result.value.status
  }
  async reuseRefresh(
    key: string,
    mirrorKey: string,
    homePath: string,
    run: (options: {
      mirrorCurrent: boolean
      onComplete?: () => void
      onMirrorComplete?: () => void
    }) => Promise<AgentHookInstallStatus>
  ): Promise<AgentHookInstallStatus> {
    const before = await readCodexLaunchPreparationInputs(homePath, 'refresh')
    const digest = before?.digest ? `refresh\0${before.digest}` : null
    const previous = this.entries.get(key)
    if (digest !== null && previous?.digest === digest) {
      return { ...previous.status }
    }
    this.entries.delete(key)
    const mirror = before?.mirror
    if (!before || !mirror) {
      this.mirrors.delete(mirrorKey)
      return run({ mirrorCurrent: false })
    }
    const mirrorCurrent = this.mirrors.get(mirrorKey)?.inputs === mirror.digest
    if (!mirrorCurrent) {
      this.mirrors.delete(mirrorKey)
    }
    if (!before.digest && mirrorCurrent) {
      return run({ mirrorCurrent: true })
    }
    let complete = false
    let mirrorComplete = false
    const scope = before.digest ? 'refresh' : 'mirror'
    const result = await withFileContentObservation(
      before.files,
      before.paths,
      async (isStillValid) => {
        const status = await run({
          mirrorCurrent,
          onComplete: before.digest
            ? () => {
                complete = true
              }
            : undefined,
          onMirrorComplete: mirrorCurrent
            ? undefined
            : () => {
                mirrorComplete = true
              }
        })
        const after =
          (complete || mirrorComplete) && isStillValid()
            ? await readCodexLaunchPreparationInputs(homePath, scope, isStillValid)
            : null
        const afterMirrorDigest = scope === 'mirror' ? after?.digest : after?.mirror?.digest
        return {
          status,
          stable: complete && after?.digest === before.digest,
          mirrorStable: (complete || mirrorComplete) && afterMirrorDigest === mirror.digest
        }
      }
    )
    if (result.matches && result.value.stable && digest !== null) {
      this.set(this.entries, key, {
        digest,
        inputs: before.digest,
        status: { ...result.value.status }
      })
    }
    if (!mirrorCurrent && result.matches && result.value.mirrorStable) {
      this.set(this.mirrors, mirrorKey, {
        digest: `mirror\0${mirror.digest}`,
        inputs: mirror.digest,
        status: { ...result.value.status }
      })
    }
    return result.value.status
  }
}
