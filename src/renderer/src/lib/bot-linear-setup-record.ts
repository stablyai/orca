// The one "Add <bot> to Linear" setup in progress, mounted outside the sidebar so closing it
// mid sign-in never drops the pending link or confirmation.
import { useSyncExternalStore } from 'react'
import type { BotRef } from './bot-hosts'
import { cancelConnectorConnect } from './connector-connect-state'
import { noteLinearSetupStarted } from './bot-linear-setup-presence'

export type LinearSetupRecord = {
  key: number
  bot: BotRef
  /** A workspace the bot is already in; undefined adds it to Linear, or to another workspace. */
  workspaceId?: string
  surface: 'dialog' | 'pill'
}

let record: LinearSetupRecord | null = null
let opened = 0
const listeners = new Set<() => void>()

function save(next: LinearSetupRecord | null): void {
  record = next
  if (next) {
    noteLinearSetupStarted()
  }
  listeners.forEach((listener) => listener())
}

function update(fields: Partial<LinearSetupRecord>): void {
  if (record) {
    save({ ...record, ...fields })
  }
}

export function readLinearSetupRecord(): LinearSetupRecord | null {
  return record
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useLinearSetupRecord(): LinearSetupRecord | null {
  return useSyncExternalStore(subscribe, readLinearSetupRecord)
}

/** Opens (or expands) Linear setup for `bot`; another bot's setup in progress ends. */
export function openLinearSetup(bot: BotRef, workspaceId?: string): void {
  if (
    record &&
    record.bot.id === bot.id &&
    record.bot.hostId === bot.hostId &&
    record.workspaceId === workspaceId
  ) {
    update({ surface: 'dialog' })
    return
  }
  closeLinearSetup()
  save({
    key: ++opened,
    bot: { hostId: bot.hostId, id: bot.id },
    workspaceId,
    surface: 'dialog'
  })
}

export function minimizeLinearSetup(): void {
  update({ surface: 'pill' })
}

export function expandLinearSetup(): void {
  update({ surface: 'dialog' })
}

/** The setup's own sign-in trips, so only those carry it on (useResumeAfterConnect). */
export function linearSetupOwner(bot: BotRef): string {
  return `linear-setup:${bot.hostId}:${bot.id}`
}

/** Ends the active Linear setup and cancels its connect trip unless already cancelled by the dialog. */
export function closeLinearSetup(options?: { cancel?: boolean }): void {
  const current = record
  if (!current) {
    return
  }
  if (options?.cancel !== false) {
    cancelConnectorConnect(current.bot.hostId, 'linear')
  }
  save(null)
}

/** Tests only: forget everything this module holds. */
export function resetLinearSetupForTests(): void {
  save(null)
}
