import type * as NewWorkspaceExecutionTargetModule from '../../../../new-workspace/creation/runtime/use-new-workspace-execution-target'
import type * as NewWorkspaceSetupScriptModule from '../../../../new-workspace/creation/runtime/use-new-workspace-setup-script'
import type { MountAdapter } from '../../scenarios/recording-scenario'
import { hookMount, performHookAction } from '../../react-mounting/hook-mount'
import { projectObservable } from '../../react-mounting/observable-model'
import type { operationModuleLoader } from '../../module-mounting/operation-module-loader'

const REPO = { id: 'repo-1', displayName: 'Repo' }

// Exclude the drawer’s native-storage repo hook; recordings cover only the declared SSH/agent/setup/capability paths.
export function newWorkspaceMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  function executionTargetAdapter(connectionId: string | null): MountAdapter {
    return ({ client }) => {
      const useTarget = modules.load<typeof NewWorkspaceExecutionTargetModule>(
        'mobile/src/new-workspace/creation/runtime/use-new-workspace-execution-target.ts'
      ).useNewWorkspaceExecutionTarget
      let state: ReturnType<typeof useTarget>
      let visible = true
      const hook = hookMount(() => {
        state = useTarget({
          client,
          hostId: 'host-1',
          executionHostId: connectionId ? `ssh:${connectionId}` : 'local',
          connectionId,
          visible
        })
      })
      return {
        action(name) {
          if (name === 'mount' || name === 'remount') {
            return hook.mount()
          }
          if (name === 'unmount') {
            return hook.unmount()
          }
          if (name === 'blur') {
            visible = false
            return hook.update()
          }
          if (name === 'connect') {
            return performHookAction(() => state.connect())
          }
          throw new Error(`Unknown execution target action: ${name}`)
        },
        state: () =>
          projectObservable({
            gate: state?.sshGate,
            detected: state?.agentDetection.ids
          }),
        dispose: hook.unmount
      }
    }
  }

  return {
    'components.execution-target': executionTargetAdapter('ssh-1'),
    'components.execution-target-local': executionTargetAdapter(null),
    'components.setup-script': ({ client }) => {
      const useSetup = modules.load<typeof NewWorkspaceSetupScriptModule>(
        'mobile/src/new-workspace/creation/runtime/use-new-workspace-setup-script.ts'
      ).useNewWorkspaceSetupScript
      let state: ReturnType<typeof useSetup>
      const hook = hookMount(() => {
        state = useSetup({
          client,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only the repo's id.
          selectedRepo: REPO as Parameters<typeof useSetup>[0]['selectedRepo']
        })
      })
      return {
        action(name) {
          if (name === 'mount') {
            return hook.mount()
          }
          throw new Error(`Unknown setup script action: ${name}`)
        },
        state: () =>
          projectObservable({
            command: state?.setupCommand,
            source: state?.setupSource,
            runPolicy: state?.setupRunPolicy,
            advanced: state?.showAdvanced,
            run: state?.runSetup
          }),
        dispose: hook.unmount
      }
    }
  }
}
