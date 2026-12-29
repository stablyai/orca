import type { CommandSpec } from '../discovery/command-spec'
import { RuntimeClientError } from '../runtime/connection/types'

type Listing = {
  rows: string
  compact: string[]
  extra: string[]
}

// Keep valid keys available even for empty lists and optional fields absent on older hosts.
const listings = new Map<string, Listing>([
  [
    'worktree ps',
    {
      rows: 'worktrees',
      compact: ['worktreeId', 'path', 'branch', 'status', 'agents.agentType', 'agents.state'],
      extra: [
        'address',
        'agents',
        'agents.activity',
        'agents.address',
        'agents.agentWait',
        'agents.botLatestRequest',
        'agents.children',
        'agents.conversationForked',
        'agents.conversationName',
        'agents.displayName',
        'agents.hasLivePty',
        'agents.interrupted',
        'agents.lastAssistantMessage',
        'agents.mainAgent',
        'agents.orcaSessionId',
        'agents.paneKey',
        'agents.parentPaneKey',
        'agents.programStatus',
        'agents.prompt',
        'agents.restoredParent',
        'agents.restoredUnconfirmed',
        'agents.stateStartedAt',
        'agents.structuredHostOwned',
        'agents.subagentObservation',
        'agents.subagents',
        'agents.taskTitle',
        'agents.toolInput',
        'agents.toolName',
        'agents.updatedAt',
        'agents.workingMode',
        'automationCreated',
        'automationName',
        'bot',
        'botHome',
        'botOwner',
        'childWorktreeIds',
        'cliCreated',
        'comment',
        'createdAt',
        'creatorProvenance',
        'crossStoreParent',
        'defaultBranch',
        'desktopOtherClient',
        'detachedHead',
        'displayName',
        'emptyChatAgentTypes',
        'environment',
        'hasAttachedPty',
        'hasHostSidebarActivity',
        'hostId',
        'identity',
        'isActive',
        'isArchived',
        'isMainWorktree',
        'isPinned',
        'lastActivityAt',
        'lastOutputAt',
        'lineageWorktreeInstanceId',
        'linkedGitLabIssue',
        'linkedGitLabMR',
        'linkedIssue',
        'linkedItems',
        'linkedLinearIssue',
        'linkedPR',
        'liveTerminalCount',
        'manualOrder',
        'parent',
        'parentWorktreeId',
        'parentWorktreeInstanceId',
        'preview',
        'priorWorktreeIds',
        'recipeEnvironment',
        'removalError',
        'removalRecorded',
        'removing',
        'repo',
        'repoId',
        'sidebarStatus',
        'smartAt',
        'smartTier',
        'sortOrder',
        'sortedByStamps',
        'terminalPlatform',
        'terminalVerdict',
        'unread',
        'unverifiableTerminalCount',
        'workingMode',
        'workspaceKind',
        'workspaceLineage',
        'workspaceStatus',
        'worktreeInstanceId'
      ]
    }
  ],
  [
    'worktree list',
    {
      rows: 'worktrees',
      compact: ['id', 'repoId', 'path', 'branch', 'displayName', 'workspaceStatus'],
      extra: [
        'automationProvenance',
        'baseRef',
        'botOwner',
        'childWorktreeIds',
        'cliProvenance',
        'comment',
        'createdAt',
        'createdWithAgent',
        'creatorProvenance',
        'crossStoreLineage',
        'diffComments',
        'displayNameMode',
        'ephemeralVmCheckoutMode',
        'firstAgentMessageRenameError',
        'git',
        'head',
        'hostId',
        'identity',
        'instanceId',
        'isArchived',
        'isBare',
        'isMainWorktree',
        'isPinned',
        'isUnread',
        'lastActivityAt',
        'lastTerminalUseAt',
        'lineage',
        'linkedAzureDevOpsPR',
        'linkedBitbucketPR',
        'linkedGitLabIssue',
        'linkedGitLabMR',
        'linkedGiteaPR',
        'linkedIssue',
        'linkedItems',
        'linkedLinearIssue',
        'linkedLinearIssueOrganizationUrlKey',
        'linkedLinearIssueWorkspaceId',
        'linkedPR',
        'linkedTaskSourceContext',
        'linkedWorkItem',
        'manualOrder',
        'mobileDiffReview',
        'orchestrationProvenance',
        'parentWorktreeId',
        'pendingFirstAgentMessageRename',
        'priorWorktreeIds',
        'projectHostSetupId',
        'projectId',
        'pushTarget',
        'runtimeOwnerEnvironmentId',
        'smartAt',
        'smartTier',
        'sortOrder',
        'sparseBaseRef',
        'sparseDirectories',
        'sparsePresetId',
        'suppressedGitHubPR',
        'taskFolderId',
        'taskFolderMembers',
        'taskFolderRoot',
        'unverified',
        'workspaceLineage'
      ]
    }
  ],
  [
    'terminal list',
    {
      rows: 'terminals',
      compact: ['handle', 'title', 'paneTitle', 'worktreePath', 'connected', 'orphaned'],
      extra: [
        'agentIdentity',
        'attention',
        'branch',
        'executionHostId',
        'exitCause',
        'incarnationId',
        'lastOutputAt',
        'leafId',
        'preview',
        'ptyId',
        'recordedPaneKey',
        'tabId',
        'verdict',
        'worktreeId',
        'writable'
      ]
    }
  ],
  [
    'repo list',
    {
      rows: 'repos',
      compact: ['id', 'displayName', 'path', 'kind'],
      extra: [
        'addedAt',
        'agentWorkspaceTrust',
        'agentWorktreeVisibility',
        'badgeColor',
        'browserProfileId',
        'connectionId',
        'customWorktreeVisibilitySources',
        'defaultJiraProject',
        'dictationTerms',
        'editorFormatter',
        'executionHostId',
        'externalWorktreeDiscoverySuppressedAt',
        'externalWorktreeInboxBaselinePaths',
        'externalWorktreeVisibility',
        'externalWorktreeVisibilityLegacy',
        'externalWorktreeVisibilityPromptDismissedAt',
        'folderUpgradeGitRootPath',
        'forgottenWorktreePaths',
        'forkSyncMode',
        'ghAccount',
        'gitRemoteIdentity',
        'gitUsername',
        'hadGitWorktreeCatalog',
        'hiddenAt',
        'hookSettings',
        'importedExternalWorktreePaths',
        'issueSourcePreference',
        'keepFolderKind',
        'linkedFolderProjectId',
        'orcadRetained',
        'projectGroupId',
        'projectGroupOrder',
        'projectHostSetupMethod',
        'repoIcon',
        'sourceControlAi',
        'symlinkPaths',
        'upstream',
        'workspaceCleanupPolicy',
        'worktreeBasePath',
        'worktreeBaseRef',
        'worktreeVisibilitySourcePreferences'
      ]
    }
  ],
  [
    'project list',
    {
      rows: 'projects',
      compact: ['id', 'displayName', 'kind', 'sourceRepoIds'],
      extra: [
        'badgeColor',
        'cloudTarget',
        'config',
        'configUpdatedAt',
        'createdAt',
        'gitRemoteIdentity',
        'isStandalone',
        'localWindowsRuntimePreference',
        'members',
        'providerIdentity',
        'repoIcon',
        'shortCode',
        'updatedAt'
      ]
    }
  ],
  [
    'bot item list',
    {
      rows: 'items',
      compact: ['uid', 'number', 'title', 'status', 'assignee'],
      extra: [
        'chat',
        'closeNote',
        'closedAt',
        'commentMail',
        'createdAt',
        'description',
        'descriptionSnippet',
        'doneMeans',
        'lastActivityAt',
        'lastEventId',
        'links',
        'madeBy',
        'othersLastEventId',
        'owner',
        'people',
        'question',
        'snoozedUntil',
        'updatedAt',
        'version',
        'wait',
        'waitingAsk'
      ]
    }
  ],
  [
    'automations list',
    {
      rows: 'automations',
      compact: ['id', 'name', 'enabled', 'agentId', 'nextRunAt'],
      extra: [
        'agentArgs',
        'baseBranch',
        'bot',
        'createdAt',
        'createdBy',
        'creationKey',
        'dtstart',
        'executionTargetGeneration',
        'executionTargetId',
        'executionTargetType',
        'extraAgentArgs',
        'lastRunAt',
        'launchPreferences',
        'launchSetup',
        'missedRunGraceMinutes',
        'missedRunPolicy',
        'on',
        'once',
        'precheck',
        'projectId',
        'prompt',
        'reuseSession',
        'rrule',
        'runContext',
        'schedulerOwner',
        'setupDecision',
        'setupTrustHash',
        'sourceContext',
        'surface',
        'timezone',
        'timezoneExplicit',
        'updatedAt',
        'workspaceId',
        'workspaceMode'
      ]
    }
  ]
])

export function withListingFlags(spec: CommandSpec): CommandSpec {
  const listing = listings.get(spec.path.join(' '))
  if (!listing) {
    return spec
  }
  return {
    ...spec,
    usage: spec.usage.replace('[--json]', '[--json [--compact | --fields <names>]]'),
    allowedFlags: [...spec.allowedFlags, 'compact', 'fields'],
    notes: [
      ...(spec.notes ?? []),
      `--compact keeps: ${listing.compact.join(', ')}. Other result metadata stays unchanged.`,
      ...(spec.path.join(' ') === 'worktree ps'
        ? ['Use --json --fields path,status,agents.state to select fields within each agent.']
        : [])
    ]
  }
}

export type ListingProjection = (result: unknown) => unknown

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pick(row: Record<string, unknown>, fields: Set<string>): Record<string, unknown> {
  return Object.fromEntries(
    [...fields].filter((field) => Object.hasOwn(row, field)).map((field) => [field, row[field]])
  )
}

export function listingProjection(
  path: string[],
  flags: ReadonlyMap<string, string | boolean>
): ListingProjection | undefined {
  const listing = listings.get(path.join(' '))
  if (!listing || (!flags.has('compact') && !flags.has('fields'))) {
    return undefined
  }
  if (!flags.has('json')) {
    throw new RuntimeClientError('invalid_argument', '--compact and --fields require --json')
  }
  if (flags.has('compact') && flags.has('fields')) {
    throw new RuntimeClientError('invalid_argument', 'Choose either --compact or --fields')
  }

  const value = flags.get('fields')
  const fields =
    value === undefined
      ? listing.compact
      : typeof value === 'string'
        ? value.split(',').map((field) => field.trim())
        : ['']
  const allowed = new Set([...listing.compact, ...listing.extra])
  const invalid = fields.find((field) => !allowed.has(field))
  if (invalid !== undefined) {
    const reason = invalid ? `Unknown field ${invalid}` : 'Missing field name'
    throw new RuntimeClientError(
      'invalid_argument',
      `${reason}. Valid fields: ${[...allowed].join(', ')}`
    )
  }

  const names = new Set(fields.filter((name) => !name.includes('.')))
  const agentFields = new Set(
    fields.filter((name) => name.startsWith('agents.')).map((name) => name.slice('agents.'.length))
  )
  return (result) => {
    if (!isRecord(result)) {
      return result
    }
    const rows = result[listing.rows]
    if (!Array.isArray(rows)) {
      return result
    }
    const selected = rows.map((row: unknown) => {
      if (!isRecord(row)) {
        return row
      }
      const out = pick(row, names)
      if (agentFields.size && !names.has('agents') && Array.isArray(row.agents)) {
        out.agents = row.agents.map((agent: unknown) =>
          isRecord(agent) ? pick(agent, agentFields) : agent
        )
      }
      return out
    })
    return { ...result, [listing.rows]: selected }
  }
}
