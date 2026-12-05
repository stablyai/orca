import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import { botLookAround, type LookAroundPatch } from '../../../../../shared/bots/bot-look-around'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { botRefKey } from '@/lib/bot-hosts'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { viewerTimeZone } from '@/components/bots/bot-look-around-copy'
import {
  probeLookAroundSetting,
  refreshLookAroundStatus,
  type LookAroundStatus
} from '@/components/bots/use-look-around-status'

import {
  createLookEditState,
  currentLookEdit,
  lookEditPreflightBase,
  lookEditScheduleKey,
  lookEditState,
  noteSavedLookSetting,
  revalidateLookEdit,
  stageLookEdit,
  withLookEditSave,
  writeLookEdit,
  type LookEditIntent,
  type LookEditState
} from './look-around-edit-intent'

type HeldEdit = {
  patch: LookAroundPatch
  state: LookEditState
  intent: LookEditIntent
  savedSchedule: string
  waitingForClock: boolean
  asking: boolean
}

export function useLookAroundEdit(
  bot: Bot,
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>,
  status: LookAroundStatus | null,
  readError: unknown
) {
  const setting = botLookAround(bot)
  const key = botRefKey(bot)
  const savedSchedule = lookEditScheduleKey(setting)
  const savedTimezone = setting.timezone
  const localIntent = useRef(createLookEditState(key))
  // A zone picked here that the bot doesn't show yet. A schedule edit meanwhile saves with it instead
  // of waiting for this editor to see the zone land, which closing Settings would never do.
  const pickedZone = useRef<{ key: string; timezone: string | null; token: number } | null>(null)
  const [pending, setHeld] = useState<HeldEdit | null>(null)
  const held =
    pending?.state.key === key && pending.savedSchedule === savedSchedule ? pending : null
  if (pending && !held) {
    setHeld(null)
  }
  const hostZone = status?.upNext.hostTimeZone
  const clockReady =
    (!readError && hostZone !== undefined) || hasRuntimeRpcErrorCode(readError, 'method_not_found')
  const askZone = !savedTimezone && hostZone !== undefined && hostZone !== viewerTimeZone()

  useLayoutEffect(() => {
    const state = lookEditState(key, localIntent.current)
    noteSavedLookSetting(state, savedSchedule, savedTimezone)
    localIntent.current = state
  }, [key, savedSchedule, savedTimezone])

  const save = useCallback(
    (next: LookAroundPatch, intent: LookEditIntent, state: LookEditState): void => {
      void withLookEditSave(state, async (current) => {
        const readCatalog = () => {
          const listed = readHostBots(bot.hostId).find((entry) => entry.id === bot.id)
          if (listed) {
            const saved = botLookAround(listed)
            noteSavedLookSetting(current, lookEditScheduleKey(saved), saved.timezone)
            return saved
          }
          return undefined
        }
        while (true) {
          if (current.write) {
            await current.write
            continue
          }
          let saved = readCatalog() ?? botLookAround(bot)
          let kept = currentLookEdit(current, intent, next)
          if (kept.times !== undefined || kept.every === 'custom' || kept.timezone !== undefined) {
            const before = lookEditPreflightBase(current)
            const { writeSequence } = current
            const live = await probeLookAroundSetting(bot)
            if (!live) {
              return
            }
            // An independent edit may have started a write during the probe.
            if (current.writeSequence !== writeSequence) {
              continue
            }
            readCatalog()
            revalidateLookEdit(current, before, live)
            saved = live
            kept = currentLookEdit(current, intent, next)
          }
          if (Object.values(kept).some((value) => value !== undefined)) {
            const schedule = kept.every !== undefined || kept.times !== undefined
            const patch = schedule ? { ...kept, editorTimeZone: viewerTimeZone() } : kept
            await writeLookEdit(current, saved, patch, hostZone, (lookAround) =>
              update({ lookAround })
            )
          }
          return
        }
      }).catch((error: unknown) => console.error('Failed to save Look around:', error))
    },
    [bot, hostZone, update]
  )

  // A completed host read or committed zone releases the pending schedule edit.
  useEffect(() => {
    if (!held) {
      return
    }
    const current = lookEditState(key, held.state)
    if (held.intent.schedule !== current.latest.schedule) {
      return
    }
    if (!savedTimezone && (!held.waitingForClock || !clockReady)) {
      return
    }
    if (askZone) {
      setHeld({ ...held, waitingForClock: false })
      return
    }
    // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- The host clock or saved zone admits this pending save.
    setHeld(null)
    save(held.patch, held.intent, current)
  }, [held, key, clockReady, askZone, savedTimezone, save])

  const change = (edit: LookAroundPatch): void => {
    const schedule = edit.every !== undefined || edit.times !== undefined
    const state = lookEditState(key, localIntent.current)
    localIntent.current = state
    const picked = pickedZone.current
    const zone =
      !savedTimezone && picked?.key === key && picked.token === state.latest.timezone
        ? picked
        : null
    const next =
      schedule && edit.timezone === undefined && zone ? { ...edit, timezone: zone.timezone } : edit
    const intent = stageLookEdit(state, next)
    if (next.timezone !== undefined) {
      pickedZone.current = { key, timezone: next.timezone, token: intent.timezone }
    }
    const choosing = schedule || next.timezone !== undefined
    if (schedule && next.timezone === undefined && !savedTimezone && (!clockReady || askZone)) {
      setHeld({
        patch: {
          ...next,
          ...(next.times !== undefined && next.every === undefined ? { every: 'custom' } : {})
        },
        intent,
        state,
        savedSchedule,
        waitingForClock: !clockReady,
        asking: true
      })
      if (!clockReady) {
        refreshLookAroundStatus(bot)
      }
      return
    }
    if (choosing) {
      setHeld(null)
    }
    save(next, intent, state)
  }

  return {
    change,
    heldEdit: held?.patch ?? null,
    asking: held?.asking ?? false,
    answerZone: (timezone: string | null) =>
      change({
        ...(held ? currentLookEdit(held.state, held.intent, held.patch) : {}),
        timezone
      }),
    dismissZone: () => {
      setHeld((previous) =>
        previous ? { ...previous, waitingForClock: false, asking: false } : null
      )
    }
  }
}
