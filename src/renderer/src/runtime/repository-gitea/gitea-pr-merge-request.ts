import type { GiteaMergeMethod, GiteaPrDetails } from '#shared/source-control/gitea/gitea-pr-types'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'

/** What `gitea.mergePR` sends: the repo the user is looking at, the method the server allows, and the head on screen. */
export type GiteaPrMergeRpcParams = {
  repo: string
  number: number
  method?: GiteaMergeMethod
  /** Never absent: the host refuses the merge when the PR moved past the head the user saw. */
  expectedHeadSha: string
  /** A merge is the user's own act, so it may start a stopped WSL distro the remote lives behind. */
  wakeWslDistro: true
}

export type GiteaMergeRequestArgs = {
  /**
   * The repo record the user selected, not the workspace root: folder sections and submodules each
   * address their own repository, and the host resolves the Gitea remote from that repo alone.
   */
  repo: { id: string; path: string }
  number: number
  method?: GiteaMergeMethod | null
  headSha: string | null | undefined
}

export type GiteaMergeMethods = {
  /** Only methods the server allows; a method outside it must never reach the menu or the call. */
  methods: GiteaMergeMethod[]
  defaultMethod: GiteaMergeMethod | null
}

/** Uppercase and lowercase hex are the same commit; compare one form only. */
export function normalizeGiteaHeadSha(value: string | null | undefined): string | null {
  const trimmed = value?.trim().toLowerCase() ?? ''
  return trimmed.length > 0 ? trimmed : null
}

/** The head the page showed and the head the server sends now: a difference means the merge is stale. */
export function giteaMergeHeadMoved(
  shownHeadSha: string | null | undefined,
  latestHeadSha: string | null | undefined
): boolean {
  const shown = normalizeGiteaHeadSha(shownHeadSha)
  const latest = normalizeGiteaHeadSha(latestHeadSha)
  return shown !== null && latest !== null && shown !== latest
}

/** Ids are stable across hosts and folder sections, so one repository never borrows another's Gitea remote. */
export function giteaRepoSelector(repo: { id: string; path: string }): string {
  return repo.id.trim().length > 0 ? repo.id : repo.path
}

/** One merge bar identity: the same PR on another host or repository must not inherit local state. */
export function giteaMergeBarKey(
  repo: {
    id: string
    path: string
    connectionId?: string | null
    executionHostId?: string | null
  },
  number: number
): string {
  return `${getRepoExecutionHostId(repo)}::${giteaRepoSelector(repo)}::${number}`
}

/**
 * A merge without a head cannot be fenced, so nothing is sent until the head is known.
 */
export function buildGiteaMergeRpcParams(
  args: GiteaMergeRequestArgs
): GiteaPrMergeRpcParams | null {
  const expectedHeadSha = normalizeGiteaHeadSha(args.headSha)
  if (!expectedHeadSha) {
    return null
  }
  return {
    repo: giteaRepoSelector(args.repo),
    number: args.number,
    // Omitted rows ask the server for its own default method.
    ...(args.method ? { method: args.method } : {}),
    expectedHeadSha,
    wakeWslDistro: true
  }
}

/** Reads the server's own answer: everything it allows, and the default it prefers among them. */
export function giteaMergeMethodsFrom(
  details: Pick<GiteaPrDetails, 'merge'> | null | undefined
): GiteaMergeMethods {
  const allowed = details?.merge?.allowed ?? []
  const preferred = details?.merge?.default ?? null
  // A default the server does not allow would send a method its own settings refuse.
  const defaultMethod = preferred && allowed.includes(preferred) ? preferred : (allowed[0] ?? null)
  return { methods: [...allowed], defaultMethod }
}
