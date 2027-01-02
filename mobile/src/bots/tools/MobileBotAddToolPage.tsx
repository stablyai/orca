// Add a tool from the phone: pasting a server URL or start command is the whole job, and the host
// reads it as the desktop's Add a tool does (bots.tools.add with its source).
import { useState, type ReactNode } from 'react'
import { botToolNameFrom, freeBotToolName } from '#shared/bot-tools'
import { ListRow, SectionHeader } from '../../components/list/ListGroup'
import { TextField } from '../../components/composer-input/TextField'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { toolChangeErrorText } from '../core/bot-failure-message'
import { useBotAgentLabel } from '../core/mobile-bot-sheet-copy'
import { useBotDraftBack } from '../settings/use-bot-draft-back'
import { botToolAdd, type PhoneOwnTool } from './bot-tool-operations'
import type { ToolsBot } from './bot-tool-words'
import { useToolAddSend } from './use-tool-add-send'

export function MobileBotAddToolPage(props: {
  client: RpcClient | null
  bot: ToolsBot
  /** The bot's tool names, so the new one gets a free name. */
  taken: ReadonlySet<string>
  /** An app's address with its blank at the default, to change before Add; its name on the bot. */
  preset?: { source: string; name: string }
  hostName: string
  online: boolean
  banner: ReactNode
  onCancel: () => void
  onAdded: (tool: PhoneOwnTool) => Promise<void>
}) {
  const t = useMobileTranslation()
  const [initialSource] = useState(props.preset?.source ?? '')
  const [source, setSource] = useState(initialSource)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const sendAdd = useToolAddSend()
  const typed = source.trim()
  const guard = useBotDraftBack(
    typed !== initialSource.trim(),
    saving,
    t('bots.tools.add', 'Add a tool'),
    props.onCancel
  )
  const cancel = () => {
    if (!guard.back() && !saving) {
      props.onCancel()
    }
    return true
  }
  useBackClaim(cancel)
  const url = /^https?:\/\//i.test(typed)
  const name = typed
    ? freeBotToolName(props.preset?.name ?? botToolNameFrom(typed), props.taken)
    : ''
  const add = () => {
    if (!props.client || !typed || saving || !props.online) {
      return
    }
    setSaving(true)
    setError(null)
    void sendAdd(props.client, botToolAdd.operation.method, typed, (host, writeId) =>
      botToolAdd.request(
        host,
        { botId: props.bot.id, source: typed, name, ...writeId },
        { failWhenDisconnected: true }
      )
    )
      .then((response) => props.onAdded(botToolAdd.interpret(response).tool))
      .catch((caught: unknown) => {
        setSaving(false)
        setError(toolChangeErrorText(caught))
      })
  }
  const agentName = useBotAgentLabel(props.bot.agent)
  return (
    <>
      {guard.prompt}
      <SheetHeader
        title={t('bots.tools.add', 'Add a tool')}
        subtitle={`${agentName} · ${props.hostName}`}
        leading={{
          label: t('common.cancel', 'Cancel'),
          symbol: 'close',
          onPress: cancel,
          disabled: saving
        }}
        trailing={{
          label: t('bots.tools.addButton', 'Add'),
          symbol: 'check',
          onPress: add,
          disabled: !typed || !props.online,
          busy: saving
        }}
      />
      {props.banner}
      <SectionHeader title={t('bots.tools.sourceLabel', 'Server URL or start command')} first />
      <TextField
        value={source}
        onChangeText={(next) => {
          setSource(next)
          setError(null)
        }}
        placeholder={t('bots.tools.sourcePlaceholder', 'https://… or npx …')}
        accessibilityLabel={t('bots.tools.sourceLabel', 'Server URL or start command')}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus
        editable={!saving}
        returnKeyType="done"
        onSubmitEditing={add}
      />
      {error ? <SettingsNote error>{error}</SettingsNote> : null}
      {typed ? (
        <SettingsSection
          title={t('bots.tools.details', 'Details')}
          footer={url ? undefined : t('bots.tools.trust', 'Only add software you trust.')}
        >
          <ListRow
            key="type"
            title={t('bots.tools.serverType', 'Server type')}
            value={
              url
                ? t('bots.tools.urlMode', 'Connect to a URL')
                : t('bots.tools.commandMode', 'Run a command')
            }
          />
          <ListRow key="name" title={t('bots.tools.serverName', 'Server name')} value={name} />
        </SettingsSection>
      ) : null}
    </>
  )
}
