import type * as UseMobileTasksWorkspaceCreateActionsModule from '../../../../tasks/workspace-creation/use-mobile-tasks-workspace-create-actions'
import type * as UseNewWorkspaceCreateSubmitModule from '../../../../new-workspace/creation/runtime/use-new-workspace-create-submit'
import type { MountAdapter } from '../../scenarios/recording-scenario'
import { hookMount, performHookAction } from '../../react-mounting/hook-mount'
import { observableModel, projectObservable } from '../../react-mounting/observable-model'
import { observeWorkspaceForm } from '../../react-mounting/observable-workspace-form'
import type { operationModuleLoader } from '../../module-mounting/operation-module-loader'

export function workspaceSettingsMounts(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  // Resolve setup in a second registration so the matrix reaches worktree.create instead of stopping at the prompt.
  function taskWorkspaceAdapter(setupResolution: {
    kind: string
    command?: string
    source?: string
    decision?: string
  }): MountAdapter {
    return (context) => {
      const useCreate = modules.load<typeof UseMobileTasksWorkspaceCreateActionsModule>(
        'mobile/src/tasks/workspace-creation/use-mobile-tasks-workspace-create-actions.tsx'
      ).useMobileTasksWorkspaceCreateActions
      const model = observableModel(context, {
        client: context.client,
        hostId: 'host-1',
        repos: [],
        tasksSupported: true,
        taskStateHydrated: true,
        runtimeTaskSettings: { disabledTuiAgents: ['claude'] },
        trustedOrcaHooks: {},
        workspaceDetectedAgentIds: new Set(['codex']),
        workspaceLastAutoName: '',
        ensureWorkspaceSshReady: async () => {},
        getWorkspaceTargetRepo: () => ({
          id: 'repo-1',
          displayName: 'Repo',
          connectionId: 'ssh-1'
        }),
        resolveCreateSetupDecision: async () => setupResolution,
        router: { push: (value: unknown) => context.effect('navigation', value) }
      })
      observeWorkspaceForm(model)
      let actions: ReturnType<typeof useCreate>
      const hook = hookMount(() => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder supplies only the members the hook reads.
        actions = useCreate(model as unknown as Parameters<typeof useCreate>[0])
      })
      return {
        action(name, args) {
          if (name === 'mount') {
            return hook.mount()
          }
          if (name === 'submit') {
            return actions.createWorkspace({
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the scenario supplies the action item as JSON, not as a typed model.
              item: (args.item ?? {
                key: 'linear:1',
                provider: 'linear',
                source: { id: 'issue-1' }
              }) as Parameters<typeof actions.createWorkspace>[0]['item'],
              agentOverride: 'claude'
            })
          }
          throw new Error(`Unknown task workspace action: ${name}`)
        },
        state: () =>
          projectObservable({
            settings: model.runtimeTaskSettings,
            error: model.error,
            creating: model.creatingKey
          }),
        dispose: hook.unmount
      }
    }
  }

  return {
    'settings.workspace-submit': (context) => {
      const useSubmit = modules.load<typeof UseNewWorkspaceCreateSubmitModule>(
        'mobile/src/new-workspace/creation/runtime/use-new-workspace-create-submit.ts'
      ).useNewWorkspaceCreateSubmit
      const model = observableModel(context, {
        client: context.client,
        repos: [],
        selectedRepo: { id: 'repo-1', displayName: 'Repo' },
        selectedAgent: { id: 'claude', label: 'Claude' },
        runtimeSettings: { disabledTuiAgents: ['claude'] },
        detectedAgentIds: new Set(['codex']),
        sshGate: { requiresConnection: false },
        composer: { name: 'recorded', createSelection: null, isNameAutoManaged: false },
        note: '',
        retiredWorktreeNames: {},
        setupCommand: null,
        setupTrust: null,
        setupRunPolicy: 'never',
        setupDecisionChoice: null,
        runSetup: false,
        trustedOrcaHooks: {},
        getWorktreeCreateCutoverSupport: async () => false,
        getBranchIntentSupport: async () => false,
        // Pin an older host so create remains worktree.create rather than agent.launch.
        getAgentLaunchSupport: async () => false,
        transitionDrawer: (view: unknown) => context.effect('drawer', view),
        onCreated: (id: unknown, name: unknown) => context.effect('created', { id, name }),
        onClose: () => context.effect('close', null),
        // Not opened from a folder.
        folderLaunch: undefined
      })
      let state: ReturnType<typeof useSubmit>
      const hook = hookMount(() => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the model is partial by construction, so the assertion is what lets it mount. It also silences the compiler: when the hook gained a required getAgentLaunchSupport, nothing failed here and the scenario threw mid-submit instead. Add the member to the model above when this hook grows one.
        state = useSubmit(model as unknown as Parameters<typeof useSubmit>[0])
      })
      return {
        action(name) {
          if (name === 'mount') {
            return hook.mount()
          }
          if (name === 'submit') {
            return performHookAction(() => state.create())
          }
          throw new Error(`Unknown submit action: ${name}`)
        },
        state: () =>
          projectObservable({
            creating: state?.creating,
            settings: model.runtimeSettings,
            error: model.error
          }),
        dispose: hook.unmount
      }
    },
    'settings.task-workspace': taskWorkspaceAdapter({
      kind: 'prompt',
      command: 'setup',
      source: 'repo'
    }),
    'settings.task-workspace-create': taskWorkspaceAdapter({
      kind: 'decision',
      decision: 'inherit'
    })
  }
}
