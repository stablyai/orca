import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { withFileContentObservation } from '../../../filesystem/file-content-observation'
import type { CodexLaunchConfigPreparation } from './codex-hook-launch-preparation'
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
      const mirror = await readCodexLaunchPreparationInputs(home, 'mirror')
      if (mirror && this.entries.get(mirrorKey)?.inputs === mirror.digest) {
        return true
      }
    }
    if (!keys.some((key) => this.entries.has(key))) {
      return false
    }
    const inputs = await readCodexLaunchPreparationInputs(home, 'install')
    return inputs !== null && keys.some((key) => this.entries.get(key)?.inputs === inputs.digest)
  }
  async reuse(
    key: string,
    homePath: string,
    context: string,
    readContext: () => string | null,
    run: (onComplete?: () => void) => Promise<AgentHookInstallStatus>,
    refresh?: { config: CodexLaunchConfigPreparation; mirrorKey: string }
  ): Promise<AgentHookInstallStatus> {
    const scope = context === 'refresh' ? 'refresh' : context === 'mirror' ? 'mirror' : 'install'
    const before = await readCodexLaunchPreparationInputs(homePath, scope)
    if (readContext() !== context) {
      this.entries.delete(key)
      return run()
    }
    const digest = before?.digest ? `${context}\0${before.digest}` : null
    const previous = this.entries.get(key)
    if (digest !== null && previous?.digest === digest) {
      return { ...previous.status }
    }
    this.entries.delete(key)
    if (!before) {
      return run()
    }
    const mirror = before.mirrorDigest
    const current = refresh && mirror && this.entries.get(refresh.mirrorKey)?.inputs === mirror
    if (current) {
      refresh.config.settle({ value: true })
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
        const copied =
          refresh && !current && !refresh.config.pendingMirror() && refresh.config.run()
        const after =
          (complete || copied) && isStillValid()
            ? await readCodexLaunchPreparationInputs(homePath, scope, isStillValid)
            : null
        return {
          status,
          stable: complete && after?.digest === before.digest && readContext() === context,
          mirrorStable: copied && after?.mirrorDigest === mirror
        }
      }
    )
    if (result.matches && refresh && mirror && result.value.mirrorStable) {
      this.entries.delete(refresh.mirrorKey)
      this.entries.set(refresh.mirrorKey, {
        digest: `mirror\0${mirror}`,
        inputs: mirror,
        status: { ...result.value.status }
      })
    }
    if (result.matches && result.value.stable && digest !== null) {
      this.entries.set(key, {
        digest,
        inputs: before.digest,
        status: { ...result.value.status }
      })
    }
    // Keep both settings and hook results for 32 homes.
    while (this.entries.size > 64) {
      this.entries.delete(this.entries.keys().next().value!)
    }
    return result.value.status
  }
}
