// A shared bot's parts as text: each file exactly as it goes out, numbered, its flagged lines marked,
// and the safety check's flag rows. The desktop's BotSharePartView and BotShareRows.
import { useEffect, useState } from 'react'
import { ShieldAlert, TriangleAlert } from 'lucide-react-native'
import type { BotShareFlagSpot } from '../../../../src/shared/bots/bot-share-flag-spots'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsNote } from '../../settings/settings-screen-frame'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { ListRow } from '../../ui/components/ListRow'
import { Spinner } from '../../ui/components/Progress'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { cn, View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { botShareErrorMessage, botShareFlagLabel, botShareFlagWhere } from './bot-share-copy'
import { botShareView, type PhoneSharePartFile } from './bot-share-operations'

/** A flag's line under an item: red for a secret, amber otherwise. */
export function FlagLine(props: { secret: boolean; children: string }) {
  const colors = useUiColors()
  return (
    <View className="mt-0.5 flex-row items-center gap-1">
      <Icon
        icon={props.secret ? ShieldAlert : TriangleAlert}
        size={16}
        color={props.secret ? colors.dangerText : colors.warningText}
      />
      <Text
        variant="footnote"
        tone={props.secret ? 'danger' : 'warning'}
        numberOfLines={1}
        className="shrink"
      >
        {props.children}
      </Text>
    </View>
  )
}

/** One flag of the safety check: what it is and where, opening its text when a page shows it. */
export function FlagRow(props: { spot: BotShareFlagSpot; onOpen: (() => void) | null }) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const secret = props.spot.flag.kind === 'secret'
  const { onOpen } = props
  return (
    <ListRow
      leading={{
        kind: 'custom',
        node: (
          <Icon
            icon={secret ? ShieldAlert : TriangleAlert}
            size={20}
            color={secret ? colors.dangerText : colors.warningText}
          />
        ),
        width: 24
      }}
      title={botShareFlagLabel(props.spot.flag.kind, t)}
      subtitle={botShareFlagWhere(props.spot, t)}
      subtitleLines={2}
      navigates={onOpen !== null}
      onPress={onOpen ? () => onOpen() : undefined}
    />
  )
}

/** A part's files, read from what the candidate was built from. */
export function SharePartFiles(props: {
  client: RpcClient | null
  botId: string
  candidateId: string
  part: string
  showNames: boolean
}) {
  const { client, botId, candidateId, part } = props
  const [files, setFiles] = useState<PhoneSharePartFile[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!client) {
      return
    }
    let current = true
    setFiles(null)
    setError(null)
    botShareView
      .request(client, { botId, candidateId, part })
      .then((reply) => botShareView.interpret(reply).files)
      .then(
        (read) => current && setFiles(read),
        (cause: unknown) => current && setError(botShareErrorMessage(cause))
      )
    return () => {
      current = false
    }
  }, [client, botId, candidateId, part])
  if (error) {
    return <SettingsNote error>{error}</SettingsNote>
  }
  if (!files) {
    return (
      <View className="items-center py-4">
        <Spinner />
      </View>
    )
  }
  return <ShareFileList files={files} showNames={props.showNames} />
}

/** A file's lines with their 1-based numbers; a line's number is its identity, as lines never move. */
function numberedLines(text: string): { number: number; line: string }[] {
  return text
    .replace(/\n$/, '')
    .split('\n')
    .map((line, index) => ({ number: index + 1, line }))
}

/** Files exactly as written, numbered, their flagged lines marked; a file's name above it when asked. */
export function ShareFileList(props: {
  files: readonly Pick<PhoneSharePartFile, 'path' | 'text' | 'flags'>[]
  showNames: boolean
}) {
  const t = useMobileTranslation()
  return (
    <View className="gap-3 pt-2">
      {props.files.map((file) => {
        const flagged = new Map(file.flags.map((flag) => [flag.line, flag.kind]))
        const kinds = [...new Set(file.flags.map((flag) => flag.kind))]
        return (
          <View key={file.path} className="gap-1">
            {props.showNames ? (
              <Text variant="mono" tone="muted" className="px-1">
                {file.path}
              </Text>
            ) : null}
            {file.text === null ? (
              <Text variant="footnote" tone="muted" className="px-1">
                {t('bots.share.binaryFile', 'Not text, so it isn’t shown.')}
              </Text>
            ) : (
              <View className="rounded-lg border border-separator bg-card p-3">
                {numberedLines(file.text).map(({ number, line }) => {
                  const kind = flagged.get(number)
                  return (
                    <View key={number} className="flex-row gap-2">
                      <Text variant="mono" tone="muted" className="w-6 text-right">
                        {number}
                      </Text>
                      <Text
                        variant="mono"
                        className={cn(
                          'flex-1',
                          kind && 'rounded-sm border',
                          kind && (kind === 'secret' ? 'border-danger' : 'border-warning')
                        )}
                      >
                        {line || ' '}
                      </Text>
                    </View>
                  )
                })}
              </View>
            )}
            {kinds.map((kind) => (
              <FlagLine key={kind} secret={kind === 'secret'}>
                {botShareFlagLabel(kind, t)}
              </FlagLine>
            ))}
          </View>
        )
      })}
    </View>
  )
}
