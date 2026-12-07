export type HostStackNavigationState = Readonly<{
  key?: string
  index?: number
  routes: readonly HostStackNavigationRoute[]
}>

export type HostStackNavigationRoute = Readonly<{
  key?: string
  name: string
  params?: Readonly<
    Partial<
      Record<
        'hostId' | 'worktreeId' | 'groupId' | 'executionHost' | 'paneKey' | 'paneIntent',
        unknown
      >
    >
  >
  state?: HostStackNavigationState
}>

export type HostStackRouteTarget = Readonly<{
  name: string
  params: Readonly<Record<string, string>>
}>

export type HostStackReplaceAction = Readonly<{
  type: 'REPLACE'
  target: string
  source: string
  payload: HostStackRouteTarget
}>

export type HostStackPushAction = Readonly<{
  type: 'PUSH'
  target: string
  payload: HostStackRouteTarget
}>

export type HostStackPopAction = Readonly<{
  type: 'POP'
  target: string
  source: string
  payload: { count: number }
}>

export type HostStackSetParamsAction = Readonly<{
  type: 'SET_PARAMS'
  target: string
  source: string
  payload: { params: Readonly<Record<string, string>> }
}>

export type HostStackRootNavigation = {
  addListener: (event: 'state', listener: () => void) => () => void
  dispatch: (
    action: HostStackReplaceAction | HostStackPushAction | HostStackSetParamsAction
  ) => void
  // Wait for hydration: notification taps can arrive before the root navigator has committed state.
  getState: () => HostStackNavigationState | undefined
}

export type HostStackHostRoute = `/h/${string}`

export type HostStackRouteHref = Readonly<{
  pathname: `/h/${string}`
  params: Readonly<Record<string, string>>
}>

export type HostStackRouter = {
  push: (route: HostStackHostRoute | HostStackRouteHref) => void
  replace: (route: HostStackRouteHref) => void
}

export type HostStackNavigationOptions = Readonly<{
  /** Wall-clock deadline (ms); prevents an expired deferred target from applying. */
  deadline?: number
  /** Request-owned cancellation signal; aborting cancels only this request, never a newer retarget. */
  signal?: AbortSignal
}>

export type HostStackNavigationController = Readonly<{
  cancel: () => void
  isActive: () => boolean
  retarget: (
    target: HostStackRouteTarget,
    openInHostDocument: boolean,
    options?: HostStackNavigationOptions
  ) => Promise<boolean>
  outcome: Promise<boolean>
}>

export type PendingHostStackNavigation = Readonly<{
  hostId: string
  controller: HostStackNavigationController
  outcome: Promise<boolean>
}>
