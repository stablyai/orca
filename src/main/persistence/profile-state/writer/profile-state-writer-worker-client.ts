import type { ProfileStateDomainReplacement } from '../../loading-store/profile-writing/profile-state-authority'
import type { AutomationRunsPatchInput } from '../automation-runs/profile-state-automation-runs-model'
import { serializeAutomationRunsPatch } from '../automation-runs/profile-state-automation-runs-patch-codec'
import type { ProfileStateDomainPatch } from '../documents/profile-state-domain-patches'
import type { ProfileSlackMirrorWrite } from '../documents/profile-state-slack-mirror'
import { ProfileStateWriterConnection } from './profile-state-writer-connection'
import './profile-state-writer-worker-path'
import './profile-state-writer-errors'

export class ProfileStateWriteWorkerClient extends ProfileStateWriterConnection {
  assertWritable(): void {
    this.assertDispatchable()
  }

  writeSerializedState(payload: Buffer): Promise<number> {
    return this.dispatch({ command: 'write-state', payload }).then((response) => response.revision)
  }

  writeCompleteSerializedDomains(
    replacements: readonly ProfileStateDomainReplacement[],
    patches?: readonly ProfileStateDomainPatch[],
    automationRunsPatch?: AutomationRunsPatchInput
  ): Promise<number> {
    try {
      this.assertDispatchable()
      const runPatch = automationRunsPatch
        ? serializeAutomationRunsPatch(automationRunsPatch)
        : undefined
      return this.dispatch({
        command: 'write-complete',
        replacements,
        ...(patches?.length ? { patches } : {}),
        ...(runPatch ? { runPatch } : {})
      }).then((response) => response.revision)
    } catch (error) {
      return Promise.reject(error)
    }
  }

  writeSerializedDomains(
    replacements: readonly ProfileStateDomainReplacement[],
    patches?: readonly ProfileStateDomainPatch[]
  ): Promise<number> {
    return this.dispatch({
      command: 'write-domains',
      replacements,
      ...(patches?.length ? { patches } : {})
    }).then((response) => response.revision)
  }

  writeAutomationRunsPatch(
    replacements: readonly ProfileStateDomainReplacement[],
    patch: AutomationRunsPatchInput,
    patches?: readonly ProfileStateDomainPatch[]
  ): Promise<number> {
    try {
      this.assertDispatchable()
      const runPatch = serializeAutomationRunsPatch(patch)
      return this.dispatch({
        command: 'write-automation',
        replacements,
        runPatch,
        ...(patches?.length ? { patches } : {})
      }).then((response) => response.revision)
    } catch (error) {
      return Promise.reject(error)
    }
  }

  writeSerializedAutomationRuns(
    replacements: readonly ProfileStateDomainReplacement[],
    runs: readonly unknown[],
    patches?: readonly ProfileStateDomainPatch[]
  ): Promise<number> {
    try {
      this.assertDispatchable()
      const runPayloads = runs.map((run) => {
        const payload = JSON.stringify(run)
        if (payload === undefined) {
          throw new Error('Automation run is not serializable')
        }
        return payload
      })
      return this.dispatch({
        command: 'write-automation',
        replacements,
        runPayloads,
        ...(patches?.length ? { patches } : {})
      }).then((response) => response.revision)
    } catch (error) {
      return Promise.reject(error)
    }
  }

  assertCurrentRevision(): Promise<number> {
    return this.dispatch({ command: 'assert-revision' }).then((response) => response.revision)
  }

  writeSlackMirror(write: ProfileSlackMirrorWrite): Promise<void> {
    return this.dispatch({ command: 'write-slack-mirror', write }).then(() => {})
  }

  writeJsonExport(targetPath: string): Promise<number> {
    return this.dispatch({ command: 'export-json', targetPath }).then(
      (response) => response.exportedRevision ?? response.revision
    )
  }

  writeLatestJsonExport(dataFile: string): Promise<number | undefined> {
    return this.dispatch({ command: 'export-latest', targetPath: dataFile }).then(
      (response) => response.exportedRevision ?? undefined
    )
  }
}
