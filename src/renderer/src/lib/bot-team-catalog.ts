import { useSyncExternalStore } from 'react'
import type { BotGroupTeam } from '../../../shared/bots/bot-group-team-schema'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { onBotsChanged } from './bots-changed-window-event'
import { listBotGroupTeams } from './bot-team-rpc'

let teams: readonly BotGroupTeam[] = []
let reading: Promise<void> | null = null
let queued: Promise<void> | null = null
let releaseNotices: (() => void) | null = null
const listeners = new Set<() => void>()

function publish(next: readonly BotGroupTeam[]): void {
  teams = next
  for (const listener of listeners) {
    listener()
  }
}

function readBotGroupTeams(): Promise<void> {
  return listBotGroupTeams()
    .then(publish)
    .catch((error: unknown) => console.error('Failed to list team templates:', error))
}

/** One read is out at a time; a burst of changes shares one more read after it. */
export function refreshBotGroupTeams(): Promise<void> {
  if (!reading) {
    reading = readBotGroupTeams().finally(() => {
      reading = null
    })
    return reading
  }
  queued ??= reading.then(() => {
    queued = null
    return refreshBotGroupTeams()
  })
  return queued
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    releaseNotices = onBotsChanged(() => void refreshBotGroupTeams(), LOCAL_EXECUTION_HOST_ID, {
      kinds: ['groups']
    })
    void refreshBotGroupTeams()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      releaseNotices?.()
      releaseNotices = null
    }
  }
}

const read = (): readonly BotGroupTeam[] => teams
const readNothing = (): readonly BotGroupTeam[] => []
const subscribeToNothing = (): (() => void) => () => {}

export function useBotGroupTeams(enabled = true): readonly BotGroupTeam[] {
  return useSyncExternalStore(
    enabled ? subscribe : subscribeToNothing,
    enabled ? read : readNothing,
    enabled ? read : readNothing
  )
}

export function useBotGroupTeamForGroup(groupId: string): BotGroupTeam | null {
  return useBotGroupTeams().find((team) => team.mainGroupId === groupId) ?? null
}
