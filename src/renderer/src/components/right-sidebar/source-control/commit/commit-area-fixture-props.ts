import type { CommitAreaProps } from './commit-area-types'

const idleFix = { prompt: null, isLaunching: false, launch: () => false }

/** A commit area with nothing staged, running or failed; a fixture overrides the part it shows. */
export const IDLE_COMMIT_AREA = {
  showComposer: true,
  commitMessage: '',
  onCommitMessageChange: () => {},
  readiness: {
    stagedCount: 0,
    hasPartiallyStagedChanges: false,
    hasUnresolvedConflicts: false
  },
  progress: {
    isStaging: false,
    isCommitting: false,
    isCreatingPr: false,
    isCreatePrIntentInFlight: false,
    isRemoteOperationActive: false,
    inFlightRemoteOpKind: null
  },
  generator: {
    enabled: false,
    agentConfigured: false,
    isGenerating: false,
    start: () => {},
    cancel: () => {}
  },
  onPrimaryAction: () => {},
  onDropdownAction: () => {},
  divergedTwinsNotice: null,
  notices: {
    commitError: null,
    commitFailureFix: idleFix,
    pushRecovery: null,
    pushFailureFix: idleFix,
    recoveryAgent: {
      enabled: false,
      worktreeId: 'fixture-workspace',
      groupId: null,
      getRecipe: () => ({}),
      saveDefault: () => {}
    },
    openAiSettings: () => {},
    remoteActionError: null,
    createPrIntentNotice: null,
    generateError: null
  }
} satisfies Omit<CommitAreaProps, 'primaryAction' | 'dropdownItems'>
