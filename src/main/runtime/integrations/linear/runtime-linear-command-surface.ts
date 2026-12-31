import type { RuntimeLinearCommands } from './runtime-linear-commands'

type LinearFacadeInstance = {
  parts: { commands: { loadLinearCommands(): Promise<RuntimeLinearCommands> } }
}

type LinearMethodBag = Record<string, (...values: unknown[]) => unknown>

type LinearCommands = RuntimeLinearCommands['connection'] &
  RuntimeLinearCommands['browse'] &
  RuntimeLinearCommands['issues'] &
  RuntimeLinearCommands['read'] &
  RuntimeLinearCommands['save'] &
  RuntimeLinearCommands['taskFields'] &
  RuntimeLinearCommands['state'] &
  RuntimeLinearCommands['comments']

type LinearGroupsByCommand = {
  [Name in keyof LinearCommands]?: {
    [Group in keyof RuntimeLinearCommands]: Name extends keyof RuntimeLinearCommands[Group]
      ? Group
      : never
  }[keyof RuntimeLinearCommands]
}

const LINEAR_COMMAND_GROUPS = {
  linearConnect: 'connection',
  linearDisconnect: 'connection',
  linearSelectWorkspace: 'connection',
  linearStatus: 'connection',
  linearTestConnection: 'connection',
  linearIssueComments: 'browse',
  linearListTeams: 'browse',
  linearListProjects: 'browse',
  linearCreateProject: 'browse',
  linearGetProject: 'browse',
  linearListProjectIssues: 'browse',
  linearListCustomViews: 'browse',
  linearGetCustomView: 'browse',
  linearListCustomViewIssues: 'browse',
  linearListCustomViewProjects: 'browse',
  linearTeamStates: 'browse',
  linearTeamLabels: 'browse',
  linearTeamMembers: 'browse',
  linearSearchIssues: 'issues',
  linearListIssues: 'issues',
  linearCreateIssue: 'issues',
  linearGetIssue: 'issues',
  linearUpdateIssue: 'issues',
  linearAddIssueComment: 'issues',
  linearSearchForAgents: 'read',
  linearIssueContext: 'read',
  linearTeamListForAgents: 'read',
  linearTeamMembersForAgents: 'read',
  linearTeamStatesForAgents: 'read',
  linearTeamLabelsForAgents: 'read',
  linearProjectListForAgents: 'read',
  linearIssueListForAgents: 'read',
  linearMcpIssueList: 'read',
  linearResolveCurrentIssue: 'read',
  resolveLinearAgentWriteTarget: 'read',
  linearIssueCreate: 'save',
  linearSaveIssue: 'save',
  linearIssueUpdateTask: 'taskFields',
  linearIssueSetState: 'state',
  linearIssueRelationWrite: 'state',
  linearIssueAddComment: 'comments',
  linearIssueAttachLink: 'comments',
  linearCommentEdit: 'comments',
  linearCommentDelete: 'comments'
} as const satisfies LinearGroupsByCommand

type LinearCommandGroups = typeof LINEAR_COMMAND_GROUPS

/** Picked from the group classes, so go-to-definition on the service reaches the method. */
export type RuntimeLinearCommandSurface = Pick<LinearCommands, keyof LinearCommandGroups>

const LINEAR_COMMAND_NAME_SET: ReadonlySet<string> = new Set(Object.keys(LINEAR_COMMAND_GROUPS))
const delegators = new WeakSet<object>()
const receiverByCommands = new WeakMap<LinearMethodBag, LinearMethodBag>()

// Preserve facade overrides/spies on reentrant this calls through a command group.
function overrideAwareReceiver(
  facade: LinearFacadeInstance,
  commands: LinearMethodBag,
  surfaceNames: ReadonlySet<string>
): LinearMethodBag {
  const cached = receiverByCommands.get(commands)
  if (cached) {
    return cached
  }
  const receiver = new Proxy(commands, {
    get(target, property, proxyReceiver) {
      if (typeof property === 'string' && surfaceNames.has(property)) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: facade is the runtime instance that may carry test overrides for surface methods.
        const override = (facade as Record<string, unknown>)[property]
        if (typeof override === 'function' && !delegators.has(override)) {
          return override.bind(facade)
        }
      }
      return Reflect.get(target, property, proxyReceiver)
    }
  })
  receiverByCommands.set(commands, receiver)
  return receiver
}

export function installRuntimeLinearCommandSurface(target: LinearFacadeInstance): void {
  for (const [name, group] of Object.entries(LINEAR_COMMAND_GROUPS)) {
    const method = {
      async [name](this: LinearFacadeInstance, ...args: unknown[]): Promise<unknown> {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a name missing from its group is typed never in RuntimeLinearCommandSurface.
        const commands = (await this.parts.commands.loadLinearCommands())[
          group
        ] as unknown as LinearMethodBag
        return commands[name].call(
          overrideAwareReceiver(this, commands, LINEAR_COMMAND_NAME_SET),
          ...args
        )
      }
    }[name]
    delegators.add(method)
    Object.defineProperty(target, name, {
      configurable: true,
      enumerable: false,
      writable: true,
      value: method
    })
  }
}
