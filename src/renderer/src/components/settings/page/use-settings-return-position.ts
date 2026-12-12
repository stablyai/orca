import { useLayoutEffect, useRef } from 'react'
import type { SettingsStoreModel } from './use-settings-store-model'
import type { SettingsInteractionController } from './use-settings-interaction-controller'
import { rememberSettingsVisit, type SettingsVisitPosition } from './settings-visit-memory'
import { watchForSettingsDeepLinkTarget } from '../navigation/settings-deep-link-target-watcher'

function isSameSubPage(model: SettingsStoreModel, position: SettingsVisitPosition): boolean {
  return (
    model.generalSubPage === position.generalSubPage &&
    model.projectSubPage === position.projectSubPage &&
    model.mcpServerSubPage?.id === position.mcpServerSubPage?.id &&
    model.mcpServerSubPage?.host === position.mcpServerSubPage?.host
  )
}

export function useSettingsReturnPosition(
  model: SettingsStoreModel,
  interactions: SettingsInteractionController
): void {
  const current = useRef(model)
  const attempted = useRef(false)
  useLayoutEffect(() => {
    current.current = model
  })

  const node = interactions.contentScrollElement
  const returnSubPageMatches =
    model.returnPosition !== null && isSameSubPage(model, model.returnPosition)
  useLayoutEffect(() => {
    if (!node) {
      return
    }
    let lastScrollTop = node.scrollTop
    const rememberScroll = (): void => {
      lastScrollTop = node.scrollTop
    }
    node.addEventListener('scroll', rememberScroll, { passive: true })
    return () => {
      node.removeEventListener('scroll', rememberScroll)
      const state = current.current
      rememberSettingsVisit(
        state.nativeAccounts
          ? null
          : {
              sectionId: state.activeSectionId,
              scrollTop: state.settingsSearchQuery.trim()
                ? 0
                : node.isConnected
                  ? node.scrollTop
                  : lastScrollTop,
              host: state.settingsHostScope.target,
              generalSubPage: state.generalSubPage,
              mcpServerSubPage: state.mcpServerSubPage,
              projectSubPage: state.projectSubPage
            }
      )
    }
  }, [node])

  useLayoutEffect(() => {
    const position = model.returnPosition
    if (!node || !position || attempted.current) {
      return
    }
    if (
      model.settingsNavigationTarget ||
      model.activeSectionId !== position.sectionId ||
      !returnSubPageMatches ||
      position.scrollTop === 0
    ) {
      attempted.current = true
      return
    }
    const restore = (): void => {
      attempted.current = true
      const latest = current.current
      if (
        !latest.settingsNavigationTarget &&
        latest.activeSectionId === position.sectionId &&
        isSameSubPage(latest, position) &&
        latest.settingsHostScope.target.kind === position.host.kind &&
        (latest.settingsHostScope.target.kind === 'local' ||
          (position.host.kind === 'environment' &&
            latest.settingsHostScope.target.environmentId === position.host.environmentId)) &&
        !interactions.pendingNavSectionRef.current &&
        !interactions.pendingScrollTargetRef.current
      ) {
        node.scrollTop = position.scrollTop
      }
    }
    const watch = watchForSettingsDeepLinkTarget({
      root: node,
      isTargetPresent: () => node.scrollHeight - node.clientHeight >= position.scrollTop,
      onTargetPresent: restore,
      onTimeout: restore,
      waitForLayout: true,
      observeAttributes: true,
      cancelOnUserInput: true,
      onCancel: () => {
        attempted.current = true
      }
    })
    const cancel = (): void => {
      attempted.current = true
      watch.cancel()
    }
    node.addEventListener('wheel', cancel, { passive: true })
    return () => {
      watch.cancel()
      node.removeEventListener('wheel', cancel)
    }
  }, [
    node,
    model.returnPosition,
    model.activeSectionId,
    returnSubPageMatches,
    model.settingsNavigationTarget,
    interactions.pendingNavSectionRef,
    interactions.pendingScrollTargetRef
  ])
}
