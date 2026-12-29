import { queueKagiPrivateInitialNavigation } from '@/lib/kagi-private-initial-navigation'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { translate } from '@/i18n/i18n'
import {
  assertManagedBrowserMaterializationAllowed,
  getClientCreationActionPolicy
} from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import {
  assertBrowserPageIdUnused,
  buildBrowserPage,
  buildWorkspaceFromPage
} from '../pages/browser-page-records'
import { getBrowserSessionProfileHostId } from '../hosts/browser-host-state'
import { resolveNewBrowserTabProfile } from '../profiles/browser-new-tab-profile'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { admitBrowserPageMount } from '@/store/slices/browser/pages/browser-page-mount-admission'
import {
  getRegisteredPairedBrowserTabCreator,
  loadPairedBrowserTabCreator
} from './paired-browser-tab-creator'
import { afterPendingEntityTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { selectFrontTab } from '../../tabs/active-tab-selection'
import { resolveCreationTarget } from '../../tabs/tab-group-state'
import { openBrowserTabThroughLayoutOwner } from './browser-tab-open-through-layout-owner'
import { browserTabOpenView } from './browser-tab-open-view'
import { resolveWebRuntimeBrowserClientTargetGroup } from '@/runtime/browser/creation/web-runtime-browser-client-target-group'
import type { BrowserSlice } from '../browser-slice-contract'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createBrowserTabActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  BrowserSlice,
  | 'createBrowserTab'
  | 'openNewBrowserTabInActiveWorkspace'
  | 'openBrowserProfileTabInActiveWorkspace'
> {
  return {
    createBrowserTab: (worktreeId, url, options) => {
      options?.validateLinkPlacement?.(get())
      assertManagedBrowserMaterializationAllowed(get(), options?.browserRuntimeEnvironmentId)
      const browserPageId = options?.browserPageId
      // A frame-drawn server names the tab by its page, so the frame that lists it is this tab.
      const workspaceId = (options?.namedByPage && browserPageId) || createBrowserUuid()
      assertBrowserPageIdUnused(get(), browserPageId)
      const page = buildBrowserPage(
        workspaceId,
        worktreeId,
        url,
        options?.title,
        options?.browserRuntimeEnvironmentId,
        browserPageId,
        options?.docLocation
      )
      if (!options?.browserRuntimeEnvironmentId && !options?.docLocation) {
        queueKagiPrivateInitialNavigation(page.id, url)
      }
      if (
        !options?.browserRuntimeEnvironmentId &&
        !options?.docLocation &&
        !options?.validateLinkPlacement
      ) {
        admitBrowserPageMount(page.id)
      }
      // Why: with no explicit profile, Settings decides, so the profile scope applies to every way a tab opens.
      const { sessionProfileId, sessionPartition } =
        options?.sessionProfileId !== undefined
          ? options
          : resolveNewBrowserTabProfile(
              get(),
              worktreeId,
              getBrowserSessionProfileHostId(
                get(),
                worktreeId,
                options?.browserRuntimeEnvironmentId
              )
            )
      const browserTab = buildWorkspaceFromPage(
        workspaceId,
        worktreeId,
        page,
        [page.id],
        sessionProfileId,
        sessionPartition
      )

      const admitLinkPageMount = (): void => {
        if (
          options?.validateLinkPlacement &&
          !options.browserRuntimeEnvironmentId &&
          !options.docLocation
        ) {
          admitBrowserPageMount(page.id)
        }
      }

      const drawHere = (): boolean => {
        const shouldActivate =
          (options?.activate ?? true) && options?.isCurrentRequest?.(browserTab.id) !== false
        set((s) => {
          options?.validateLinkPlacement?.(s)
          return {
            browserTabsByWorktree: {
              ...s.browserTabsByWorktree,
              [worktreeId]: [...(s.browserTabsByWorktree[worktreeId] ?? []), browserTab]
            },
            browserPagesByWorkspace: {
              ...s.browserPagesByWorkspace,
              [workspaceId]: [page]
            },
            ...browserTabOpenView(
              s,
              worktreeId,
              browserTab,
              page,
              shouldActivate ? options : { ...options, activate: false }
            )
          }
        })

        const state = get()
        const alreadyHasUnifiedTab = (state.unifiedTabsByWorktree[worktreeId] ?? []).some(
          (t) => t.contentType === 'browser' && t.entityId === workspaceId
        )
        if (!alreadyHasUnifiedTab) {
          let created
          try {
            created = state.createUnifiedTab(worktreeId, 'browser', {
              ...(options?.validateLinkPlacement
                ? { validatePlacement: options.validateLinkPlacement }
                : {}),
              ...(options?.namedByPage ? { id: workspaceId } : {}),
              entityId: workspaceId,
              label: browserTab.title,
              targetGroupId: options?.targetGroupId,
              ...(options?.split ? { split: options.split } : {}),
              ...(options?.afterTabId ? { afterTabId: options.afterTabId } : {}),
              ...(options?.showInGroup ? { showInGroup: true } : {}),
              // Why no routing-host default: a substituted host would disown the wrapper from its worktree.
              ...(options?.executionHostId ? { executionHostId: options.executionHostId } : {}),
              activate: shouldActivate
            })
          } catch (error) {
            if (options?.validateLinkPlacement) {
              get().closeBrowserTab(workspaceId, { reason: 'cleanup' })
            }
            throw error
          }
          // Why: unified creation already selected the tab and recorded the visit; only the group moves.
          if (shouldActivate && created) {
            get().focusGroup(worktreeId, created.groupId)
          }
        }
        admitLinkPageMount()
        return shouldActivate
      }
      // Main opens the tab under these ids and its frame draws it.
      if (
        openBrowserTabThroughLayoutOwner(get, {
          worktreeId,
          browserTab,
          page,
          options,
          showView: (activate) => {
            set((s) =>
              browserTabOpenView(
                s,
                worktreeId,
                browserTab,
                page,
                activate ? options : { ...options, activate: false }
              )
            )
            admitLinkPageMount()
          },
          drawHere
        })
      ) {
        return browserTab
      }
      const activated = drawHere()
      // Why: activating by creation must reach main like a tab switch does, or main's active tab lags the UI.
      // Main ignores a page id it never registered, so a paired-runtime page needs no owner lookup.
      if (
        activated &&
        !page.browserRuntimeEnvironmentId &&
        typeof window !== 'undefined' &&
        window.api?.browser
      ) {
        window.api.browser.notifyActiveTabChanged({ browserPageId: page.id }).catch(() => {})
      }
      return browserTab
    },

    openNewBrowserTabInActiveWorkspace: createOpenNewBrowserTabAction(get),

    openBrowserProfileTabInActiveWorkspace: async (url, profileId) => {
      const state = get()
      const worktreeId = state.activeWorktreeId
      if (!worktreeId) {
        return false
      }
      const browserAvailability = getClientCreationActionPolicy(state, worktreeId)[
        'managed-browser'
      ]
      if (browserAvailability.state !== 'enabled') {
        return false
      }
      const runtimeEnvironmentId = runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
      if (browserAvailability.provider === 'paired-runtime') {
        if (!runtimeEnvironmentId) {
          return false
        }
        const createPairedBrowserTab =
          getRegisteredPairedBrowserTabCreator() ?? (await loadPairedBrowserTabCreator())
        try {
          return await createPairedBrowserTab({
            worktreeId,
            environmentId: runtimeEnvironmentId,
            url,
            profileId: profileId ?? 'default'
          })
        } catch (error) {
          console.warn('[browser] remote profile tab creation failed:', errorMessage(error))
          return false
        }
      }
      get().createBrowserTab(worktreeId, url, {
        activate: true,
        sessionProfileId: profileId,
        browserRuntimeEnvironmentId: null
      })
      return true
    }
  }
}

function createOpenNewBrowserTabAction(
  get: AppStoreGet
): BrowserSlice['openNewBrowserTabInActiveWorkspace'] {
  return async (groupId, splitDirection, options) => {
    const state = get()
    // Why: the invoking group owns its workspace; global selection may already point elsewhere.
    const target = resolveCreationTarget(state, groupId)
    const worktreeId = target.worktreeId
    if (!worktreeId) {
      return
    }
    const browserAvailability = getClientCreationActionPolicy(state, worktreeId)['managed-browser']
    if (browserAvailability.state !== 'enabled') {
      throw new Error(browserAvailability.reason)
    }
    const defaultUrl = state.browserDefaultUrl ?? 'about:blank'
    const split = splitDirection ? { sourceGroupId: groupId, splitDirection } : undefined
    const runtimeEnvironmentId = runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
    if (browserAvailability.provider === 'paired-runtime') {
      if (!runtimeEnvironmentId) {
        throw new Error('The paired runtime browser provider is unavailable.')
      }
      // The registered path stages on the click; a cold runtime loads before staging.
      const createPairedBrowserTab =
        getRegisteredPairedBrowserTabCreator() ?? (await loadPairedBrowserTabCreator())
      if (options?.isCurrentRequest?.() === false) {
        return
      }
      try {
        const created = await createPairedBrowserTab({
          worktreeId,
          environmentId: runtimeEnvironmentId,
          url: defaultUrl,
          ...options,
          ...resolveWebRuntimeBrowserClientTargetGroup(
            get(),
            { workspaceId: worktreeId, targetGroupId: target.groupId, split },
            runtimeEnvironmentId
          )
        })
        if (options?.isCurrentRequest?.() === false) {
          return
        }
        if (created) {
          get().recordFeatureInteraction('browser-tab-created')
          return
        }
      } catch (error) {
        if (options?.isCurrentRequest?.() === false) {
          return
        }
        // Why: browser.headless.v1 remotes succeed above, so a failure here is real; surface it instead of a confusing local-tab fallback (split ownership).
        console.warn('[browser] remote browser tab creation failed:', errorMessage(error))
        throw error
      }
      throw new Error('The paired runtime could not create a managed browser tab.')
    }
    const current = options?.isCurrentRequest
    const previous = current ? selectFrontTab(state)?.id : undefined
    let superseded = false
    const canActivate = (browserTabId: string): boolean => {
      const front = selectFrontTab(get())
      return !superseded && (front?.id === previous || front?.entityId === browserTabId)
    }
    const browser = get().createBrowserTab(worktreeId, defaultUrl, {
      isCurrentRequest: current
        ? (browserTabId) => current() && canActivate(browserTabId)
        : undefined,
      title: translate('auto.store.slices.browser.d175274b6d', 'New Browser Tab'),
      focusAddressBar: true,
      browserRuntimeEnvironmentId: null,
      ...(split ? { split } : { targetGroupId: target.groupId })
    })
    if (current) {
      const stop = subscribeAppStoreKeys(
        ['activeGroupIdByWorktree', 'groupsByWorktree', 'unifiedTabsByWorktree'],
        () => {
          superseded ||= !canActivate(browser.id)
        }
      )
      try {
        await new Promise<void>((resolve) =>
          afterPendingEntityTabs(worktreeId, browser.id, resolve)
        )
      } finally {
        stop()
      }
      if (!current()) {
        return
      }
      if (!get().browserTabsByWorktree[worktreeId]?.some((tab) => tab.id === browser.id)) {
        throw new Error('The browser tab could not be opened.')
      }
    }
    get().recordFeatureInteraction('browser-tab-created')
  }
}
