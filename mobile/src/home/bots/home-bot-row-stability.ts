import type { BotRowLine } from '#shared/bots/sidebar/bot-row-line'
import type { ConnectorAccessRequest } from '#shared/connector-bot-access-contract'
import type { MobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { areStructurallyEqual } from '../../worktree/catalog/structural-equality'
import type { HomeBotRow } from './home-bot-row-views'

export type HomeBotGroupFace = { id: string; name: string; avatar: MobileBotAvatarSource }

export function sameAvatarSource(a: MobileBotAvatarSource, b: MobileBotAvatarSource): boolean {
  if (a === b) {
    return true
  }
  if (a.kind !== b.kind) {
    return false
  }
  switch (a.kind) {
    case 'mascot':
      return b.kind === 'mascot' && a.id === b.id && a.color === b.color && a.outfit === b.outfit
    case 'image':
      return b.kind === 'image' && a.uri === b.uri
    case 'upload':
      return (
        b.kind === 'upload' &&
        a.hostKey === b.hostKey &&
        a.botId === b.botId &&
        a.avatar === b.avatar &&
        a.text === b.text
      )
    case 'text':
      return b.kind === 'text' && a.text === b.text
  }
}

export function sameGroupFaces(
  a: readonly HomeBotGroupFace[],
  b: readonly HomeBotGroupFace[]
): boolean {
  if (a === b) {
    return true
  }
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!
    const right = b[i]!
    if (
      left.id !== right.id ||
      left.name !== right.name ||
      !sameAvatarSource(left.avatar, right.avatar)
    ) {
      return false
    }
  }
  return true
}

function sameBotRowLine(a: BotRowLine | null, b: BotRowLine | null): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.kind !== b.kind) {
    return false
  }
  switch (a.kind) {
    case 'moving':
      return b.kind === 'moving' && a.text === b.text
    case 'paused':
    case 'permissionNeeded':
    case 'reading':
      return true
    case 'replying':
      return (
        b.kind === 'replying' &&
        a.paneKey === b.paneKey &&
        a.place?.source === b.place?.source &&
        a.place?.label === b.place?.label
      )
    case 'activity':
      return (
        b.kind === 'activity' &&
        a.text === b.text &&
        a.isMessage === b.isMessage &&
        a.at === b.at &&
        a.paneKey === b.paneKey &&
        a.place?.source === b.place?.source &&
        a.place?.label === b.place?.label
      )
    case 'needYouElsewhere':
    case 'workingElsewhere':
      return b.kind === a.kind && a.count === b.count
    case 'wait':
      return (
        b.kind === 'wait' &&
        a.more === b.more &&
        a.wait.label === b.wait.label &&
        a.wait.by === b.wait.by
      )
  }
}

function sameAccessRequests(
  a: readonly ConnectorAccessRequest[] | undefined,
  b: readonly ConnectorAccessRequest[] | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}

function sameHomeBotRow(a: HomeBotRow, b: HomeBotRow): boolean {
  if (a === b) {
    return true
  }
  if (
    a.kind !== b.kind ||
    a.key !== b.key ||
    a.placeKey !== b.placeKey ||
    a.computerKey !== b.computerKey ||
    a.pairedHostId !== b.pairedHostId ||
    a.executionHost !== b.executionHost ||
    a.hostLabel !== b.hostLabel ||
    a.title !== b.title ||
    a.preview !== b.preview ||
    a.age !== b.age ||
    a.unread !== b.unread ||
    a.needsYou !== b.needsYou ||
    a.activityAt !== b.activityAt ||
    a.offline !== b.offline ||
    a.pending !== b.pending
  ) {
    return false
  }
  if (a.kind === 'bot' && b.kind === 'bot') {
    return (
      a.bot === b.bot &&
      a.dot === b.dot &&
      a.asking === b.asking &&
      a.lineText === b.lineText &&
      a.itemsNeedingYou === b.itemsNeedingYou &&
      sameBotRowLine(a.line, b.line) &&
      areStructurallyEqual(a.chats, b.chats) &&
      sameAccessRequests(a.accessRequests, b.accessRequests)
    )
  }
  if (a.kind === 'group' && b.kind === 'group') {
    return a.group === b.group && a.dot === b.dot && sameGroupFaces(a.faces, b.faces)
  }
  if (a.kind === 'shared' && b.kind === 'shared') {
    return (
      a.environmentId === b.environmentId && a.dot === b.dot && sameAvatarSource(a.avatar, b.avatar)
    )
  }
  return false
}

/** Keeps unchanged HomeBotRow references (and the array reference when every entry matches). */
export function reuseUnchangedHomeBotRows(
  previous: readonly HomeBotRow[],
  next: readonly HomeBotRow[]
): readonly HomeBotRow[] {
  if (previous.length === 0) {
    return next
  }
  const previousByKey = new Map<string, HomeBotRow>()
  for (const row of previous) {
    previousByKey.set(row.key, row)
  }
  let allSameOrder = previous.length === next.length
  const stabilized: HomeBotRow[] = []
  for (let i = 0; i < next.length; i += 1) {
    const candidate = next[i]!
    const prior = previousByKey.get(candidate.key)
    const kept = prior && sameHomeBotRow(prior, candidate) ? prior : candidate
    stabilized.push(kept)
    if (allSameOrder && kept !== previous[i]) {
      allSameOrder = false
    }
  }
  return allSameOrder ? previous : stabilized
}
