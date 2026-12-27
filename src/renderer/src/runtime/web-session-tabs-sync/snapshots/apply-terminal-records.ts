import { presentationRecordDraft, finishPresentationRecord } from './presentation-record-drafts'
import { terminalLayoutEqual } from '../../../../../shared/workspace-layout/terminal-topology/terminal-layout-equality'
import type { prepareWebSessionTabsSnapshotGroups } from './apply-preparation-groups'
import { sameStringArray, writableWebSessionTabsRecord } from './state-equality-core'

type TerminalRecordContext = ReturnType<typeof prepareWebSessionTabsSnapshotGroups>

export function applyTerminalRecordUpdates(context: TerminalRecordContext) {
  const {
    state,
    batchContext,
    mirroredTerminalTabs,
    removedTerminalResourceIds,
    removedTerminalIds,
    exactProvisionalHandoffs
  } = context

  const ptyDraft = presentationRecordDraft(state, 'ptyIdsByTabId', batchContext)
  for (const removedId of removedTerminalResourceIds) {
    ptyDraft.delete(removedId)
  }
  for (const { tab, ptyIds } of mirroredTerminalTabs) {
    if (ptyIds.length === 0) {
      ptyDraft.delete(tab.id)
    } else if (!sameStringArray(ptyDraft.get(tab.id) ?? [], ptyIds)) {
      ptyDraft.set(tab.id, ptyIds)
    }
  }
  const nextPtyIdsByTabId = finishPresentationRecord(state, 'ptyIdsByTabId', ptyDraft, batchContext)

  const layoutDraft = presentationRecordDraft(state, 'terminalLayoutsByTabId', batchContext)
  for (const removedId of removedTerminalResourceIds) {
    layoutDraft.delete(removedId)
  }
  for (const { tab, layout } of mirroredTerminalTabs) {
    if (!terminalLayoutEqual(layoutDraft.get(tab.id), layout)) {
      layoutDraft.set(tab.id, layout)
    }
  }
  const nextTerminalLayoutsByTabId = finishPresentationRecord(
    state,
    'terminalLayoutsByTabId',
    layoutDraft,
    batchContext
  )

  // Local-only home retires with tabs but host frames never rewrite live entries; keeping it outside layout preserves this ownership.
  let nextLocalOnlyScrollbackByTabId = state.localOnlyScrollbackByTabId
  for (const removedId of removedTerminalResourceIds) {
    if (!nextLocalOnlyScrollbackByTabId?.[removedId]) {
      continue
    }
    nextLocalOnlyScrollbackByTabId =
      nextLocalOnlyScrollbackByTabId === state.localOnlyScrollbackByTabId
        ? writableWebSessionTabsRecord(state, 'localOnlyScrollbackByTabId', batchContext)
        : nextLocalOnlyScrollbackByTabId
    delete nextLocalOnlyScrollbackByTabId[removedId]
  }

  let nextUnreadTerminalTabs = state.unreadTerminalTabs
  for (const removedId of removedTerminalIds) {
    if (!nextUnreadTerminalTabs[removedId]) {
      continue
    }
    nextUnreadTerminalTabs =
      nextUnreadTerminalTabs === state.unreadTerminalTabs
        ? writableWebSessionTabsRecord(state, 'unreadTerminalTabs', batchContext)
        : nextUnreadTerminalTabs
    delete nextUnreadTerminalTabs[removedId]
  }

  const pendingStartupByTabId = state.pendingStartupByTabId ?? {}
  let nextPendingStartupByTabId = pendingStartupByTabId
  let pendingStartupDraft: ReturnType<
    typeof presentationRecordDraft<'pendingStartupByTabId'>
  > | null = null
  const automaticAgentResumeClaimsByTabId = state.automaticAgentResumeClaimsByTabId ?? {}
  let nextAutomaticAgentResumeClaimsByTabId = automaticAgentResumeClaimsByTabId
  for (const removedId of exactProvisionalHandoffs) {
    if (
      state.pendingStartupByTabId &&
      (pendingStartupDraft
        ? pendingStartupDraft.get(removedId)
        : state.pendingStartupByTabId[removedId])
    ) {
      pendingStartupDraft ??= presentationRecordDraft(state, 'pendingStartupByTabId', batchContext)
      pendingStartupDraft.delete(removedId)
    }
    if (nextAutomaticAgentResumeClaimsByTabId[removedId]) {
      nextAutomaticAgentResumeClaimsByTabId =
        nextAutomaticAgentResumeClaimsByTabId === automaticAgentResumeClaimsByTabId
          ? writableWebSessionTabsRecord(state, 'automaticAgentResumeClaimsByTabId', batchContext)
          : nextAutomaticAgentResumeClaimsByTabId
      delete nextAutomaticAgentResumeClaimsByTabId[removedId]
    }
  }
  if (pendingStartupDraft) {
    nextPendingStartupByTabId = finishPresentationRecord(
      state,
      'pendingStartupByTabId',
      pendingStartupDraft,
      batchContext
    )
  }

  return {
    ...context,
    nextPtyIdsByTabId,
    nextTerminalLayoutsByTabId,
    nextLocalOnlyScrollbackByTabId,
    nextUnreadTerminalTabs,
    pendingStartupByTabId,
    nextPendingStartupByTabId,
    automaticAgentResumeClaimsByTabId,
    nextAutomaticAgentResumeClaimsByTabId
  }
}
