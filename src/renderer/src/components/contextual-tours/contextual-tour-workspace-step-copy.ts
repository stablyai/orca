import { translate } from '@/i18n/i18n'
import type {
  ContextualTourStepCopyOptions,
  LocalizedContextualTourStepCopy
} from './contextual-tour-step-copy'

type StepCopyThunk = (options?: ContextualTourStepCopyOptions) => LocalizedContextualTourStepCopy

export const WORKSPACE_LOCALIZED_STEP_COPY = {
  'agent-sessions-parallel': (options) => ({
    title: translate(
      'auto.components.contextual.tours.contextual.tour.step.copy.agent.sessions.parallel.title',
      'Start another task in parallel'
    ),
    body: options?.isFolderWorkspace
      ? translate(
          'components.contextualTours.agentSessions.parallel.folderBody',
          'Open another workspace to keep parallel tasks separate.'
        )
      : translate(
          'auto.components.contextual.tours.contextual.tour.step.copy.agent.sessions.parallel.body',
          'Each worktree gets its own branch, so parallel work stays separate.'
        )
  }),
  'floating-workspace-scratchpad': () => ({
    title: translate(
      'auto.components.contextual.tours.contextual.tour.step.copy.floating.workspace.scratchpad.title',
      'Or use it as a scratchpad'
    ),
    body: translate(
      'auto.components.contextual.tours.contextual.tour.step.copy.floating.workspace.scratchpad.body',
      'Open agents, terminals, notes, and browser tabs without cluttering your current workspace.'
    )
  }),
  'workspace-creation-project': (options) => ({
    title: translate(
      'auto.components.contextual.tours.contextual.tour.step.copy.workspace.creation.project.title',
      'Pick a project'
    ),
    body: options?.isFolderWorkspace
      ? translate(
          'components.contextualTours.workspaceCreation.project.folderBody',
          'Choose the project for this workspace.'
        )
      : translate(
          'auto.components.contextual.tours.contextual.tour.step.copy.workspace.creation.project.body',
          'Each task gets its own worktree and branch.'
        )
  }),
  'workspace-creation-name': (options) => ({
    title: translate(
      'auto.components.contextual.tours.contextual.tour.step.copy.workspace.creation.name.title',
      'Name your workspace'
    ),
    body: options?.isFolderWorkspace
      ? translate(
          'components.contextualTours.workspaceCreation.name.folderBody',
          'Leave blank to auto-name.'
        )
      : translate(
          'auto.components.contextual.tours.contextual.tour.step.copy.workspace.creation.name.body',
          'Link an issue or PR, or leave blank to auto-name.'
        )
  }),
  'workspace-creation-agent': (options) => ({
    title: translate(
      'auto.components.contextual.tours.contextual.tour.step.copy.workspace.creation.agent.title',
      'Choose an agent'
    ),
    body: options?.isFolderWorkspace
      ? translate(
          'components.contextualTours.workspaceCreation.agent.folderBody',
          'Opens when this workspace is created.'
        )
      : translate(
          'auto.components.contextual.tours.contextual.tour.step.copy.workspace.creation.agent.body',
          'Opens when this worktree is created.'
        )
  })
} satisfies Record<string, StepCopyThunk>
