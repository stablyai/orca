// @protected-copy: drawn inside the security-surface setup dialog
import React, { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { botPluginCalls } from '@/lib/bot-connector-host-calls'
import { refreshBotPlugins, useBotPlugins } from '@/lib/bot-plugin-state'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import type { Bot } from '#shared/bot-types'
import type {
  ConnectorPluginApp,
  ConnectorPluginClaim,
  ConnectorPluginRefusal,
  ConnectorPluginSignIn
} from '#shared/connector-bot-plugin-contract'
import { LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE } from '#shared/connectors/local-connector-host-contract'
import { ConnectorClaimStep } from '../connectors/ConnectorClaimStep'
import { ConnectorSetupHeader, SignedInAs } from '../connectors/connector-connect-parts'
import { ConnectorSetupDialog, useSetupStepAside } from '../connectors/connector-setup-surface'
import { useBotComputerLabel } from '../hosts/use-bot-host-label'
import {
  pluginLoginsUnreadable,
  pluginNotRunning,
  pluginSays,
  pluginUnreachable
} from './bot-plugin-card-face'
import { PLUGIN_BRAND } from './plugin-setup-request'
import { PluginLoginStep } from './PluginLoginStep'
import { PluginSignInStep } from './PluginSignInStep'
import { usePluginSignIn } from './use-plugin-sign-in'

const POLL_MS = 2_000

/** Asks whether the owner has sent the code of an account yet. */
function useClaimState(
  calls: ReturnType<typeof botPluginCalls>,
  bot: Pick<Bot, 'id' | 'hostId'>,
  waitingFor: string | null,
  onClaim: (claim: ConnectorPluginClaim | null) => void
): void {
  const { id: botId, hostId } = bot
  const tell = useEffectEvent(onClaim)
  useEffect(() => {
    if (!waitingFor) {
      return undefined
    }
    let timer: ReturnType<typeof setTimeout>
    let alive = true
    const poll = async (): Promise<void> => {
      const read = await calls.claimState({ botId, accountId: waitingFor })
      if (!alive) {
        return
      }
      if (read.ok) {
        // Null: removed elsewhere, so it starts over.
        tell(read.value)
      }
      if (!read.ok || read.value?.status === 'pending') {
        timer = setTimeout(() => void poll(), POLL_MS)
      } else {
        void refreshBotPlugins(hostId)
      }
    }
    timer = setTimeout(() => void poll(), POLL_MS)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [hostId, botId, calls, waitingFor])
}

/** Connects a bot to a plugin's chat app: its login, then who the owner is there. */
export function BotPluginSetupDialog(p: {
  bot: Bot
  app: ConnectorPluginApp
  title: string
  accountId?: string
  claim?: ConnectorPluginClaim
  onClose: () => void
}): React.JSX.Element {
  const { bot, accountId } = p
  const t = useTranslate()
  const aside = useSetupStepAside()
  const view = useBotPlugins(bot.hostId)
  // The fields of a plugin updated meanwhile; for one that was turned off, Connect says it.
  const app =
    (view.status === 'ready' &&
      view.apps.find((now) => now.pluginKey === p.app.pluginKey && now.app === p.app.app)) ||
    p.app
  const calls = useMemo(() => botPluginCalls(bot.hostId), [bot.hostId])
  const [claim, setClaim] = useState(p.claim ?? null)
  const [refusal, setRefusal] = useState<ConnectorPluginRefusal | null>(null)
  const [busy, setBusy] = useState(false)
  const [unsaved, setUnsaved] = useState(false)
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [signIn, setSignIn] = useState<ConnectorPluginSignIn | null>(null)
  const unreadable =
    view.status === 'ready' && view.failure === LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
  const [replacing, setReplacing] = useState(false)
  const host =
    useBotComputerLabel(bot.hostId) ?? t('bots.telegram.card.thisComputer', 'this computer')
  const closed = useRef(false)
  const began = useRef(false)
  useEffect(() => {
    closed.current = false
    return () => void (closed.current = true)
  }, [])

  const connect = async (login: Record<string, string>): Promise<void> => {
    setRefusal(null)
    setTyped(login)
    setBusy(true)
    const { pluginKey, app: id } = app
    const result = await calls.connect({
      botId: bot.id,
      pluginKey,
      app: id,
      login,
      accountId,
      ...(replacing ? { replaceUnreadable: true } : {})
    })
    await take(result.ok ? result.value : { status: 'refused', reason: 'failed' })
  }

  const take = async (
    value: ConnectorPluginClaim | ConnectorPluginRefusal | ConnectorPluginSignIn
  ): Promise<void> => {
    if (value.status === 'signing-in') {
      if (closed.current) {
        await calls.stopSignIn({ botId: bot.id, signIn: value.signIn })
      } else {
        setSignIn(value)
      }
      return
    }
    if (closed.current && value.status === 'pending' && !accountId) {
      // Nobody is left to send its code.
      await calls.disconnect({ botId: bot.id, accountId: value.accountId })
    }
    void refreshBotPlugins(bot.hostId)
    if (closed.current) {
      return
    }
    setBusy(false)
    setSignIn(null)
    if (accountId && value.status === 'refused' && value.reason === 'gone') {
      p.onClose()
    } else if (value.status === 'refused') {
      setRefusal(value)
    } else {
      setClaim(value)
    }
  }
  // With nothing to type there is nothing to wait for, as when Orca's own setups show a code.
  const canStart =
    !claim && view.status === 'ready' && app.fields.length === 0 && (!unreadable || replacing)
  const start = useEffectEvent(() => {
    if (!began.current) {
      began.current = true
      void connect({})
    }
  })
  useEffect(() => {
    if (canStart) {
      start()
    }
  }, [canStart])
  const answer = usePluginSignIn(calls, bot.id, signIn?.signIn ?? null, (news) => void take(news))

  const accountOf = (wanted?: string) =>
    view.status === 'ready' ? view.accounts.find(({ id }) => id === wanted) : undefined
  const live = accountOf(claim?.accountId)
  const saved = accountOf(accountId)
  const trouble =
    live?.state === 'plugin-stopped'
      ? pluginNotRunning(app.pluginKey, t)
      : live?.text && live.state !== 'connected'
        ? pluginSays(app.name, live.text, t)
        : live?.state === 'waiting'
          ? pluginUnreachable(app.name, t)
          : undefined
  // The form is gone while its login signs in.
  const signingInUnsaved =
    signIn !== null &&
    Object.entries(typed).some(
      ([key, value]) => value.trim() !== '' && value !== saved?.typed?.[key]
    )
  useClaimState(calls, bot, claim?.status === 'pending' ? claim.accountId : null, setClaim)

  return (
    <ConnectorSetupDialog
      open
      onOpenChange={(open) => !open && p.onClose()}
      aside={aside}
      connector={PLUGIN_BRAND}
      service={app.name}
      botName={bot.name}
      waiting={signIn !== null}
      contentClassName="sm:max-w-[456px]"
      onInteractOutside={preventOutsideDismissWhenDirty(() => unsaved || signingInUnsaved)}
    >
      {!claim && unreadable && !replacing ? (
        <>
          <ConnectorSetupHeader connector={PLUGIN_BRAND} title={p.title} intro="" />
          <p className="text-sm text-muted-foreground">{pluginLoginsUnreadable(bot, host, t)}</p>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={p.onClose}>
              {t('bots.telegram.setup.cancel', 'Cancel')}
            </Button>
            {bot.shareViewer ? null : (
              <Button type="button" onClick={() => setReplacing(true)}>
                {t('bots.telegram.card.setUpAgain', 'Set up again')}
              </Button>
            )}
          </DialogFooter>
        </>
      ) : signIn ? (
        <PluginSignInStep
          service={app.name}
          title={p.title}
          signIn={signIn}
          onUnsavedChange={setUnsaved}
          onAnswer={answer}
          onClose={p.onClose}
        />
      ) : !claim ? (
        <PluginLoginStep
          app={app}
          title={p.title}
          refusal={refusal}
          busy={busy}
          initial={{ ...saved?.typed, ...typed }}
          saved={saved?.typed}
          onUnsavedChange={setUnsaved}
          onEdit={() => setRefusal(null)}
          onSubmit={(login) => void connect(login)}
          onClose={p.onClose}
        />
      ) : claim.status === 'pending' ? (
        <ConnectorClaimStep
          connector={PLUGIN_BRAND}
          title={p.title}
          lead={t(
            'bots.lark.manual.pairingPrompt',
            'Send this message in a direct message to {{name}} in {{service}} so Orca knows you own the app.',
            { name: claim.name ?? bot.name, service: app.name }
          )}
          code={claim.code}
          trouble={trouble}
          onClose={p.onClose}
        />
      ) : (
        <>
          <ConnectorSetupHeader
            connector={PLUGIN_BRAND}
            done
            title={t('bots.lark.setup.isIn', '{{name}} is in {{service}}', {
              name: bot.name,
              service: app.name
            })}
            intro=""
            line={<SignedInAs who={claim.owner.name ?? claim.owner.id} onNotYou={null} />}
          />
          <DialogFooter>
            <Button type="button" autoFocus onClick={p.onClose}>
              {t('bots.telegram.setup.done', 'Done')}
            </Button>
          </DialogFooter>
        </>
      )}
    </ConnectorSetupDialog>
  )
}
