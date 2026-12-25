import type { RefObject } from 'react'
import { callBotRpc } from '@/lib/bot-hosts'
import type { useTranslate } from '@/i18n/use-translate'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type { GroupWorkspaceSource } from './BotGroupWorkspacePicker'
import {
  confirmed,
  readPendingDelivery,
  reconcilePendingReadAcrossPages,
  same,
  writePendingDelivery,
  type PendingReadDelivery,
  type Snapshot,
  type Target
} from './bot-group-workspace-options'

export type PickerActionContext = {
  group: BotGroup
  threadId?: string
  members: readonly { id: string; name: string }[]
  source: GroupWorkspaceSource
  key: { hostId: BotGroup['hostId']; id: string }
  snapshot: Snapshot | undefined
  seat: string
  file: string
  loading: boolean
  saving: boolean
  problem: string
  conflict: string
  pendingDeliveryKey: string
  uncertain: RefObject<PendingReadDelivery | undefined>
  busy: RefObject<boolean>
  request: RefObject<number>
  readBoundary?: () => Element | null
  setHasPendingRead: (v: boolean) => void
  setSaving: (v: boolean) => void
  setLoading: (v: boolean) => void
  setConfirm: (v: boolean) => void
  setReplacement: (v: Target | undefined) => void
  setSnapshot: (v: Snapshot | undefined) => void
  setShownPath: (v: string) => void
  setBoundary: (v: Element | null) => void
  setPendingNotFound: (v: boolean) => void
  setProblem: (v: string) => void
  setFile: (v: string) => void
  setOpen: (v: boolean) => void
  refresh: (reveal?: Target & { revision: number }) => Promise<void>
  t: ReturnType<typeof useTranslate>
}

function clearPendingRead(ctx: PickerActionContext) {
  ctx.uncertain.current = undefined
  writePendingDelivery(ctx.pendingDeliveryKey, undefined)
  ctx.setHasPendingRead(false)
  ctx.setPendingNotFound(false)
}

function memberBotName(ctx: PickerActionContext, seatId: string): string | undefined {
  const botId = ctx.group.members.find((s) => s.sessionId === seatId)?.botId
  return ctx.members.find((m) => m.id === botId)?.name
}

export function runDiscardPendingRead(ctx: PickerActionContext) {
  if (ctx.busy.current) {
    return
  }
  clearPendingRead(ctx)
  ctx.setProblem('')
  ctx.setFile('')
}

export async function runResendOriginalRead(ctx: PickerActionContext) {
  const persisted = ctx.uncertain.current ?? readPendingDelivery(ctx.pendingDeliveryKey)
  if (
    !persisted ||
    ctx.threadId ||
    ctx.busy.current ||
    !ctx.snapshot?.readOnlySeats?.includes(persisted.seat)
  ) {
    return
  }
  const botName = memberBotName(ctx, persisted.seat)
  if (!botName) {
    return
  }
  ctx.busy.current = true
  ctx.setSaving(true)
  ctx.setProblem('')
  try {
    await callBotRpc(ctx.group, 'bots.groups.send', {
      groupId: ctx.group.id,
      revision: ctx.group.revision,
      messageId: persisted.id,
      text: `@${botName}\n${ctx.t('bots.groups.workspace.readFile', 'Read this file for the group')} · ${persisted.file}`,
      workspaceRead: {
        seat: persisted.seat,
        file: persisted.file,
        revision: ctx.snapshot.revision
      }
    })
    clearPendingRead(ctx)
    ctx.setFile('')
    ctx.setOpen(false)
  } catch {
    ctx.setProblem(
      ctx.t(
        'bots.groups.workspace.verifySend',
        'Delivery needs verification. Check the original message before sending again.'
      )
    )
  } finally {
    ctx.busy.current = false
    ctx.setSaving(false)
  }
}

export async function runSendWorkspaceRead(ctx: PickerActionContext) {
  if (ctx.threadId || ctx.busy.current || !ctx.snapshot?.readOnlySeats?.includes(ctx.seat)) {
    return
  }
  const botName = memberBotName(ctx, ctx.seat)
  if (!botName || !ctx.file.trim()) {
    return
  }
  ctx.busy.current = true
  ctx.setSaving(true)
  ctx.setPendingNotFound(false)
  const persisted = ctx.uncertain.current ?? readPendingDelivery(ctx.pendingDeliveryKey)
  const req = persisted ?? {
    id: createNonSecureContextUuid(),
    file: ctx.file,
    seat: ctx.seat,
    revision: ctx.snapshot.revision
  }
  try {
    if (persisted) {
      ctx.uncertain.current = persisted
      const found = await reconcilePendingReadAcrossPages(
        (beforeSequence) =>
          callBotRpc(ctx.group, 'bots.groups.read', {
            groupId: ctx.group.id,
            ...(beforeSequence !== undefined ? { beforeSequence } : {})
          }),
        req
      )
      if (!found) {
        ctx.setPendingNotFound(true)
        ctx.setProblem(
          ctx.t(
            'bots.groups.workspace.readNotFound',
            'Original delivery was not found in room history. Resend with the same ID or discard.'
          )
        )
        return
      }
    } else {
      ctx.uncertain.current = req
      writePendingDelivery(ctx.pendingDeliveryKey, req)
      ctx.setHasPendingRead(true)
      await callBotRpc(ctx.group, 'bots.groups.send', {
        groupId: ctx.group.id,
        revision: ctx.group.revision,
        messageId: req.id,
        text: `@${botName}\n${ctx.t('bots.groups.workspace.readFile', 'Read this file for the group')} · ${ctx.file}`,
        workspaceRead: { seat: ctx.seat, file: ctx.file, revision: ctx.snapshot.revision }
      })
    }
    clearPendingRead(ctx)
    ctx.setFile('')
    ctx.setOpen(false)
  } catch {
    ctx.setProblem(
      ctx.t(
        'bots.groups.workspace.verifySend',
        'Delivery needs verification. Check the original message before sending again.'
      )
    )
  } finally {
    ctx.busy.current = false
    ctx.setSaving(false)
  }
}

export async function runChangeWorkspace(
  ctx: PickerActionContext,
  next: Target | null,
  readOnlySeats?: string[]
) {
  if (!ctx.snapshot || ctx.busy.current || ctx.loading || ctx.problem) {
    return
  }
  if (!readOnlySeats && same(ctx.snapshot.target, next)) {
    ctx.setOpen(false)
    return
  }
  ctx.busy.current = true
  ctx.setShownPath('')
  ctx.setSaving(true)
  ctx.setProblem('')
  const ticket = ++ctx.request.current
  try {
    const revision = await ctx.source.save(ctx.key, next, ctx.snapshot.revision, readOnlySeats)
    if (ticket !== ctx.request.current) {
      return
    }
    const actual = await ctx.source.read(ctx.key)
    if (ticket !== ctx.request.current) {
      return
    }
    if (actual.pendingStop) {
      ctx.setProblem(
        ctx.t('bots.groups.workspace.unstopped', 'Old tasks may still write. Dispatch is paused.')
      )
      return
    }
    const seatsMismatch =
      Boolean(readOnlySeats) &&
      JSON.stringify([...(actual.readOnlySeats ?? [])].sort()) !==
        JSON.stringify([...(readOnlySeats ?? [])].sort())
    if (!confirmed(actual, next, ctx.snapshot.revision, revision) || seatsMismatch) {
      ctx.setProblem(ctx.conflict)
      return
    }
    ctx.setReplacement(undefined)
    ctx.setSnapshot(actual)
    ctx.setOpen(false)
  } catch (error) {
    if (ticket === ctx.request.current) {
      ctx.setProblem(
        error instanceof Error && error.message === 'pending-stop'
          ? ctx.t(
              'bots.groups.workspace.unstopped',
              'Old tasks may still write. Dispatch is paused.'
            )
          : error instanceof Error && error.message === 'conflict'
            ? ctx.conflict
            : ctx.t(
                'bots.groups.workspace.unconfirmed',
                'Save unconfirmed. Refresh to check before changing again.'
              )
      )
    }
  } finally {
    if (ticket === ctx.request.current) {
      ctx.busy.current = false
      ctx.setSaving(false)
      ctx.setConfirm(false)
    }
  }
}

export function runTogglePicker(ctx: PickerActionContext, value: boolean) {
  if (ctx.busy.current) {
    if (value || ctx.saving) {
      return
    }
    ctx.request.current++
    ctx.busy.current = false
    ctx.setLoading(false)
  }
  ctx.setReplacement(undefined)
  ctx.setConfirm(false)
  ctx.setOpen(value)
  ctx.setShownPath('')
  if (value) {
    ctx.setBoundary(ctx.readBoundary?.() ?? null)
    if (!ctx.problem) {
      void ctx.refresh()
    }
  }
}
