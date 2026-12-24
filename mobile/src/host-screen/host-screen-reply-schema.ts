import * as z from 'zod'
import type { PersistedUIState } from '../../../src/shared/orca-profiles/persisted-ui-state-types'
import type { RepoIcon } from '../../../src/shared/repository/appearance/repo-icon'
import { keptCheckoutCertainty } from '../../../src/shared/worktree/create-types'
import {
  hostUnionArms,
  salvagedOptional,
  salvagingArray
} from '../../../src/shared/validation/zod-salvage'
import { NODE_PLATFORM_NAMES } from '../transport/connection/mobile-runtime-host-platform'

export const WORKSPACE_GROUP_BY_ARMS = hostUnionArms<PersistedUIState['groupBy']>({
  none: true,
  'workspace-status': true,
  repo: true,
  'pr-status': true
})
export const WORKSPACE_SORT_BY_ARMS = hostUnionArms<PersistedUIState['sortBy']>({
  name: true,
  smart: true,
  recent: true,
  repo: true,
  manual: true
})

const WORKSPACE_PROJECT_ORDER_ARMS = hostUnionArms<PersistedUIState['projectOrderBy']>({
  manual: true,
  recent: true
})
const WORKSPACE_AGENT_ACTIVITY_LAYOUT_ARMS = hostUnionArms<
  NonNullable<PersistedUIState['agentActivityDisplayMode']>
>({ compact: true, full: true })

const repoIconBranches = {
  lucide: z.looseObject({ type: z.literal('lucide'), name: z.string() }),
  emoji: z.looseObject({ type: z.literal('emoji'), emoji: z.string() }),
  letters: z.looseObject({ type: z.literal('letters'), text: z.string() }),
  image: z.looseObject({
    type: z.literal('image'),
    src: z.string(),
    label: salvagedOptional('label', z.string())
  })
} satisfies Readonly<Record<RepoIcon['type'], z.ZodType>>
const mobileRepoIconSchema = z.union([
  repoIconBranches.lucide,
  repoIconBranches.emoji,
  repoIconBranches.letters,
  repoIconBranches.image
])

export function readMobileRepoIcon(value: unknown): MobileHostRepoIcon | null {
  const parsed = mobileRepoIconSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

// Drop catalog rows without id/displayName; salvage badgeColor and unknown icon arms to the renderer’s existing fallbacks. path labels older hosts’ repo sections.
// Image icons read only src/label; leave source opaque so newer source arms do not erase usable images.
// Keep host ids as strings: getRepoExecutionHostId already maps unknown spellings to local, preserving newer hosts’ rows.
export const hostRepoCatalogRepos = salvagingArray(
  z.looseObject({
    id: z.string(),
    displayName: z.string(),
    path: salvagedOptional('path', z.string()),
    badgeColor: salvagedOptional('badgeColor', z.string()),
    repoIcon: salvagedOptional('repoIcon', mobileRepoIconSchema),
    connectionId: salvagedOptional('connectionId', z.string().nullable()),
    executionHostId: salvagedOptional('executionHostId', z.string().nullable())
  })
)

export const hostRepoCatalogSchema = z
  .looseObject({ repos: hostRepoCatalogRepos })
  .transform((reply) => reply.repos)

/** Image icons' ids by `hostId|repoId` (repoIconFeedKey); older hosts send none. */
export const hostRepoIconIdsSchema = z.record(z.string(), z.string())

// Snapshot reads: `unchanged` names the catalog the caller holds; older hosts always answer repos.
export const hostRepoCatalogSnapshotSchema = z.union([
  z
    .looseObject({ unchanged: z.literal(true), snapshotId: z.string() })
    .transform(({ snapshotId }) => ({ kind: 'unchanged' as const, snapshotId })),
  z
    .looseObject({
      repos: hostRepoCatalogRepos,
      snapshotId: salvagedOptional('snapshotId', z.string().min(1).max(128)),
      repoIconIds: salvagedOptional('repoIconIds', hostRepoIconIdsSchema)
    })
    .transform(({ repos, snapshotId, repoIconIds }) => ({
      kind: 'catalog' as const,
      repos,
      snapshotId: snapshotId ?? null,
      repoIconIds: repoIconIds ?? {}
    }))
])

// Keep target parsing total: absent/malformed targets yield [] and labels degrade to host ids on older hosts. A throw here would also skip the subsequent platform write.
export const hostSshTargetSummarySchema = z.looseObject({
  id: z.string(),
  label: z.string(),
  // Read raw: an arm a newer desktop adds must leave the badge as it is, not read as a verdict.
  connected: salvagedOptional('connected', z.boolean()),
  connectionStatus: salvagedOptional('connectionStatus', z.string())
})

export const hostSshTargetSummariesSchema = z
  .looseObject({
    targets: salvagedOptional('targets', salvagingArray(hostSshTargetSummarySchema))
  })
  .transform((reply) => reply.targets ?? [])
  .catch(() => [])

// Use the host’s process.platform, never the phone’s. Unknown/non-string payloads degrade to null, preserving later metadata writes.
// The closed arm set follows Node’s platform domain, which determines path conventions.
export const hostPlatformSchema = z
  .looseObject({ platform: salvagedOptional('platform', z.enum(NODE_PLATFORM_NAMES)) })
  .transform((reply) => reply.platform ?? null)
  .catch(() => null)

// Salvage settings to the current local value; unknown group/sort arms already have mapping fallbacks.
// Keep status rows opaque but require an array for downstream find calls; retain the ui wrapper requirement so malformed replies reach the existing screen catch.
export const hostViewSettingsSchema = z
  .looseObject({
    ui: z.looseObject({
      groupBy: salvagedOptional('groupBy', z.enum(WORKSPACE_GROUP_BY_ARMS)),
      sortBy: salvagedOptional('sortBy', z.enum(WORKSPACE_SORT_BY_ARMS)),
      hideSleepingWorkspaces: salvagedOptional('hideSleepingWorkspaces', z.boolean()),
      hideDefaultBranchWorkspace: salvagedOptional('hideDefaultBranchWorkspace', z.boolean()),
      hideAutomationGeneratedWorkspaces: salvagedOptional(
        'hideAutomationGeneratedWorkspaces',
        z.boolean()
      ),
      hideCliCreatedWorkspaces: salvagedOptional('hideCliCreatedWorkspaces', z.boolean()),
      hideDetachedHeadWorkspaces: salvagedOptional('hideDetachedHeadWorkspaces', z.boolean()),
      hideWorkspacesByStatus: salvagedOptional('hideWorkspacesByStatus', z.boolean()),
      hiddenWorkspaceStatusIds: salvagedOptional('hiddenWorkspaceStatusIds', z.array(z.string())),
      // Sent only to this host's own phone (client-ui.ts); absent means the host keeps it local.
      hideWorkspacesFromOtherDevices: salvagedOptional(
        'hideWorkspacesFromOtherDevices',
        z.boolean()
      ),
      projectOrderBy: salvagedOptional('projectOrderBy', z.enum(WORKSPACE_PROJECT_ORDER_ARMS)),
      // Kept as strings: a property a newer desktop adds is carried back unchanged on write.
      worktreeCardProperties: salvagedOptional('worktreeCardProperties', z.array(z.string())),
      agentActivityDisplayMode: salvagedOptional(
        'agentActivityDisplayMode',
        z.enum(WORKSPACE_AGENT_ACTIVITY_LAYOUT_ARMS)
      ),
      alwaysShowDefaultBranchWorkspace: salvagedOptional(
        'alwaysShowDefaultBranchWorkspace',
        z.boolean()
      ),
      filterRepoIds: salvagedOptional('filterRepoIds', z.array(z.string())),
      collapsedGroups: salvagedOptional('collapsedGroups', z.array(z.string())),
      workspaceStatuses: salvagedOptional(
        'workspaceStatuses',
        z.array(z.looseObject({ id: z.string(), label: z.string() }))
      ),
      visibleWorkspaceHostIds: salvagedOptional(
        'visibleWorkspaceHostIds',
        z.array(z.string()).nullable()
      ),
      workspaceHostScope: salvagedOptional('workspaceHostScope', z.string())
    })
  })
  .transform((reply) => reply.ui)

// Most writes read acceptance alone; keep activation opaque for its second consumer.
// headlessActivationNeedsHostRenderer is a total guard inside a fire-and-forget startup task: a throwing reader would cause an unhandled rejection and skip terminal loading.
export const hostScreenUnreadReplySchema = z.unknown()

// Whether the host answered the delete by keeping the workspace. Anything unrecognized is a plain acceptance, as older hosts send.
export const worktreeRemovalReplySchema = z
  .looseObject({
    replacementCheckoutAtPath: z.literal(true).optional().catch(undefined),
    replacementCheckoutUnconfirmed: z.literal(true).optional().catch(undefined)
  })
  .catch({})
  .transform(keptCheckoutCertainty)

// null: no orca.yaml archive script needs trust. Absent (older host) or malformed: unknown, so the hook does not run.
export const worktreeArchiveHookTrustSchema = z
  .looseObject({
    archiveTrust: salvagedOptional(
      'archiveTrust',
      z
        .looseObject({
          contentHash: z.string().min(1),
          scriptContent: z.string(),
          // The folder every workspace shares, where a folder owner's archive runs; older hosts omit it.
          sharedFolder: z.string().optional()
        })
        .nullable()
    )
  })
  .transform((reply) => reply.archiveTrust)

export type HostRepoCatalogRow = z.output<typeof hostRepoCatalogSchema>[number]

export type MobileHostRepoIcon = NonNullable<
  z.output<typeof hostRepoCatalogSchema>[number]['repoIcon']
>

export type MobileRenderableRepoIcon = MobileHostRepoIcon | RepoIcon
