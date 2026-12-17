// Whether the connected app sends live reply cards or fell back to plain replies.
import { useTranslate } from '@/i18n/use-translate'
import type { ConnectorLarkStreamingState } from '../../../../../shared/connector-bot-lark-contract'

export function LarkStreamingLine({
  streaming,
  service
}: {
  streaming: ConnectorLarkStreamingState | undefined
  service: string
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!streaming) {
    return null
  }
  const text =
    streaming.mode === 'cards'
      ? t(
          'bots.lark.streaming.cards',
          'Replies show Orca’s steps and answer in one {{service}} card as it works.',
          { service }
        )
      : streaming.reason === 'permission'
        ? streaming.missing && streaming.missing.length > 0
          ? t(
              'bots.lark.streaming.missing',
              'Live replies are off: the app lacks {{scopes}}. {{service}} gets a notice, then the final answer. Grant it and publish a new app version.',
              { scopes: streaming.missing.join(', '), service }
            )
          : t(
              'bots.lark.streaming.permission',
              'Live replies are off: {{service}} says the app lacks permission to edit the live card. {{service}} gets a notice, then the final answer.',
              { service }
            )
        : t(
            'bots.lark.streaming.denied',
            'Live replies are off: {{service}} refused the live card edits. {{service}} gets the final answer as a normal reply.',
            { service }
          )
  return <p className="mb-3 text-xs text-muted-foreground">{text}</p>
}
