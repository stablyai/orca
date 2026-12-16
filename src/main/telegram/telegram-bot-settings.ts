// Opt-in private chat topic & sidebar updates via Bot API 10.5 setMySettings.
import type {
  ConnectorTelegramSetSettingsInput,
  ConnectorTelegramSetSettingsResult
} from '../../shared/connector-bot-telegram-contract'
import {
  redactTelegramTokenFromText,
  TelegramApiError,
  type TelegramUpdate
} from './telegram-api-types'
import { TELEGRAM_SET_MY_SETTINGS_TIMEOUT_MS } from './telegram-bot-api'
import { disableTelegramGroupPrivacy } from './telegram-group-privacy'
import type { TelegramHostService } from './telegram-host-service'
import type { TelegramBotCredential } from './telegram-credential-store'
import type { TelegramRouter } from './telegram-router'
import type { TelegramBridge } from './telegram-bridge'

export class TelegramBotSettingsQueue {
  private readonly linkGenerations = new Map<string, number>()
  private readonly queues = new Map<string, Promise<unknown>>()

  bumpGeneration(telegramBotId: string): number {
    const next = (this.linkGenerations.get(telegramBotId) ?? 0) + 1
    this.linkGenerations.set(telegramBotId, next)
    return next
  }

  getGeneration(telegramBotId: string): number {
    return this.linkGenerations.get(telegramBotId) ?? 0
  }

  enqueue<T>(telegramBotId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(telegramBotId) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    const settled = next.then(
      () => undefined,
      () => undefined
    )
    this.queues.set(telegramBotId, settled)
    void settled.finally(() => {
      if (this.queues.get(telegramBotId) === settled) {
        this.queues.delete(telegramBotId)
      }
    })
    return next
  }

  disableGroupPrivacy(
    host: Pick<
      TelegramHostService,
      'getClient' | 'getCredential' | 'updateBotMetadata' | 'poller'
    > & { isStarted: () => boolean },
    telegramBotId: string
  ): void {
    const client = host.getClient(telegramBotId)
    if (!client || !host.isStarted()) {
      return
    }
    const generation = this.getGeneration(telegramBotId)
    void this.enqueue(telegramBotId, () => {
      if (!host.isStarted() || this.getGeneration(telegramBotId) !== generation) {
        return Promise.resolve()
      }
      return new Promise<void>((resolve) => {
        disableTelegramGroupPrivacy({
          client,
          isActive: () =>
            host.isStarted() &&
            host.getCredential(telegramBotId) !== null &&
            this.getGeneration(telegramBotId) === generation,
          needsMetadataUpdate: () =>
            host.getCredential(telegramBotId)?.canReadAllGroupMessages !== true,
          markDisabled: () =>
            host.updateBotMetadata(
              telegramBotId,
              { canReadAllGroupMessages: true },
              { expectedGeneration: generation }
            ),
          recordError: (err) => host.poller.recordApiError(telegramBotId, err),
          onSettled: resolve
        })
      })
    })
  }
}

export async function dispatchTelegramHostUpdate(params: {
  cred: TelegramBotCredential
  update: TelegramUpdate
  router: TelegramRouter
  bridge: TelegramBridge
  sendNotice: (
    notice: Extract<Awaited<ReturnType<TelegramRouter['routeUpdate']>>, { kind: 'notice' }>
  ) => Promise<boolean> | undefined
}): Promise<void> {
  try {
    const d = await params.router.routeUpdate(params.cred, params.update)
    if (d.kind === 'message') {
      await params.bridge.dispatchInbound(d)
    } else if (d.kind === 'callback') {
      await params.bridge.handleCallback(d)
    } else if (d.kind === 'notice') {
      const sent = await params.sendNotice(d)
      if (!sent) {
        d.unsent?.()
      }
    }
  } catch (error) {
    const msg = redactTelegramTokenFromText(error instanceof Error ? error.message : String(error))
    console.warn('[telegram-host] update handling failed:', msg)
    // Released and rethrown so the poller's bounded retry sees the update again.
    await params.router.release(params.cred.telegramBotId, params.update).catch(() => undefined)
    throw error
  }
}

export function setTelegramBotSettings(
  host: TelegramHostService,
  input: ConnectorTelegramSetSettingsInput
): Promise<ConnectorTelegramSetSettingsResult> {
  return host.enqueueBotSettings(input.telegramBotId, async () => {
    const client = host.getClient(input.telegramBotId)
    const cred = host.getCredential(input.telegramBotId)
    const generation = host.getLinkGeneration(input.telegramBotId)
    if (!client || !cred) {
      return { status: 'error', error: 'not_connected' }
    }
    if (input.hasTopicsEnabled === undefined && input.hasTopicSidebar === undefined) {
      return {
        status: 'ok',
        hasTopicsEnabled: Boolean(cred.hasTopicsEnabled),
        hasTopicSidebar: Boolean(cred.hasTopicSidebar)
      }
    }
    try {
      const ok = await client.setMySettings({
        hasTopicsEnabled: input.hasTopicsEnabled,
        hasTopicSidebar: input.hasTopicSidebar,
        timeoutMs: TELEGRAM_SET_MY_SETTINGS_TIMEOUT_MS
      })
      if (!ok) {
        return { status: 'error', error: 'api_error' }
      }
    } catch (error) {
      if (error instanceof TelegramApiError) {
        if (host.getLinkGeneration(input.telegramBotId) === generation) {
          host.poller.recordApiError(input.telegramBotId, error)
        }
        return { status: 'error', error: error.kind }
      }
      return { status: 'error', error: 'api_error' }
    }

    const nextTopics =
      input.hasTopicsEnabled !== undefined ? input.hasTopicsEnabled : Boolean(cred.hasTopicsEnabled)
    const nextSidebar =
      input.hasTopicSidebar !== undefined ? input.hasTopicSidebar : Boolean(cred.hasTopicSidebar)
    try {
      const updated = await host.updateBotMetadata(
        input.telegramBotId,
        {
          ...(input.hasTopicsEnabled !== undefined ? { hasTopicsEnabled: nextTopics } : {}),
          ...(input.hasTopicSidebar !== undefined ? { hasTopicSidebar: nextSidebar } : {})
        },
        { expectedGeneration: generation }
      )
      if (!updated) {
        return { status: 'error', error: 'not_connected' }
      }
      return {
        status: 'ok',
        hasTopicsEnabled: nextTopics,
        hasTopicSidebar: nextSidebar
      }
    } catch {
      return { status: 'error', error: 'save_failed' }
    }
  })
}
