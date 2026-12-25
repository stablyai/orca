import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { withFileContentObservation } from '../../../filesystem/file-content-observation'
import { readCodexLaunchPreparationInputs } from './codex-launch-preparation-inputs'

export class CodexLaunchPreparationCache {
  private readonly entries = new Map<
    string,
    { digest: string; inputs: string; status: AgentHookInstallStatus }
  >()
  clear(): void {
    this.entries.clear()
  }
  delete(key: string): void {
    this.entries.delete(key)
  }
  async matches(home: string, keys: string[], mirrorKey: string): Promise<boolean> {
    if (this.entries.has(mirrorKey)) {
      const mirror = await readCodexLaunchPreparationInputs(home, undefined, true)
      if (mirror && this.entries.get(mirrorKey)?.inputs === mirror.digest) {
        return true
      }
    }
    if (!keys.some((key) => this.entries.has(key))) {
      return false
    }
    const inputs = await readCodexLaunchPreparationInputs(home)
    return inputs !== null && keys.some((key) => this.entries.get(key)?.inputs === inputs.digest)
  }
  async reuse(
    key: string,
    homePath: string,
    context: string,
    readContext: () => string | null,
    run: (onComplete?: () => void) => Promise<AgentHookInstallStatus>
  ): Promise<AgentHookInstallStatus> {
    const mirrorOnly = context === 'mirror'
    const before = await readCodexLaunchPreparationInputs(homePath, undefined, mirrorOnly)
    if (readContext() !== context) {
      this.entries.delete(key)
      return run()
    }
    const digest = before ? `${context}\0${before.digest}` : null
    const previous = this.entries.get(key)
    if (digest !== null && previous?.digest === digest) {
      return { ...previous.status }
    }
    this.entries.delete(key)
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
          (await readCodexLaunchPreparationInputs(homePath, isStillValid, mirrorOnly))?.digest ===
            before.digest &&
          readContext() === context
        return { status, stable }
      }
    )
    if (complete && result.matches && result.value.stable && digest !== null) {
      this.entries.set(key, {
        digest,
        inputs: before.digest,
        status: { ...result.value.status }
      })
      if (this.entries.size > 32) {
        this.entries.delete(this.entries.keys().next().value!)
      }
    }
    return result.value.status
  }
}
