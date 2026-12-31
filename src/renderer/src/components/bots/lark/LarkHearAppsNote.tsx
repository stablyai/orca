import React, { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { Trans } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { botLarkCalls } from '@/lib/bot-lark-calls'
import { larkMembersOf, type Bot, type BotLarkApp } from '#shared/bot-types'
import { HOW_TO_ASK_ESCAPED } from '../connectors/BotHowToAsk'
import { larkAppPermissionsUrl } from './lark-setup-step'

/** Under Who can ask: names the permission this app lacks to hear the other apps listed there. */
export function LarkHearAppsNote({
  bot,
  app,
  serverAddress,
  className
}: {
  bot: Bot
  app: BotLarkApp
  /** Of a company's own server. */
  serverAddress?: string
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const { hostId } = bot
  const { appId, region } = app
  const names = larkMembersOf(bot.members, appId)
    .filter((member) => member.kind === 'app')
    .map((member) => member.name || member.id)
  const listsApps = names.length > 0
  // Only a sure "no" shows the line: an older host, a refusal or a failed read stays quiet.
  const [missing, setMissing] = useState(false)

  useEffect(() => {
    setMissing(false)
    if (!listsApps) {
      return
    }
    let latest: symbol | null = null
    const ask = (): void => {
      const asked = Symbol('check')
      latest = asked
      void botLarkCalls(hostId)
        .hearsApps({ appId })
        .then(
          (res) => res.ok && res.value.hearsApps === false,
          () => false
        )
        .then((next) => {
          if (asked === latest) {
            setMissing(next)
          }
        })
    }
    ask()
    // The permission is turned on in a browser, so look again on the way back.
    window.addEventListener('focus', ask)
    return () => {
      latest = null
      window.removeEventListener('focus', ask)
    }
  }, [hostId, appId, listsApps])

  if (!missing || !listsApps) {
    return null
  }
  const values = {
    names: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(names),
    ...HOW_TO_ASK_ESCAPED
  }
  return (
    <p className={className}>
      <Trans
        i18n={i18n}
        defaults={
          region === 'feishu'
            ? t(
                'bots.lark.whoCanAsk.hearAppsFeishu',
                'To hear {{names}}, turn on “Receive mentions from other bots and users” in <permissions>Feishu permissions</permissions>',
                values
              )
            : t(
                'bots.lark.whoCanAsk.hearAppsLark',
                'To hear {{names}}, turn on “Receive mentions from other bots and users” in <permissions>Lark permissions</permissions>',
                values
              )
        }
        shouldUnescape
        components={{
          // Not <link>: that is a void HTML tag, so its words would land outside the button.
          permissions: (
            <PermissionsLink
              open={() => openAppHttpLink(larkAppPermissionsUrl({ region, appId, serverAddress }))}
            />
          )
        }}
      />
    </p>
  )
}

// Trans fills `children` with the translated words.
export function PermissionsLink(p: {
  open: () => void
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <Button type="button" variant="link" size="inlineText" onClick={p.open}>
      {p.children}
      <ExternalLink className="size-3" />
    </Button>
  )
}
