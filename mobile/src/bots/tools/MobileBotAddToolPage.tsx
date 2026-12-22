// Add a tool from the phone: pasting a server URL or start command is the whole job, and the host
// reads it as the desktop's Add a tool does (bots.tools.add with its source).
import { useState, type ReactNode } from 'react'
import { botToolNameFrom, freeBotToolName } from '../../../../src/shared/bot-tools'
import { BOTS_TOOLS_SERVER_NAME_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { ListRow, SectionHeader } from '../../components/list/ListGroup'
import { TextField } from '../../components/composer-input/TextField'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { useOptionalRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botAgentLabel } from '../mobile-bot-sheet-copy'
import { botToolAdd, type PhoneOwnTool } from './bot-tool-operations'
import type { ToolsBot } from './bot-tool-words'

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
  const [source, setSource] = useState(props.preset?.source ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const namesFromServer = useOptionalRouteCapability(BOTS_TOOLS_SERVER_NAME_RUNTIME_CAPABILITY)
  useBackClaim(() => {
    if (!saving) {
      props.onCancel()
    }
    return true
  })
  const typed = source.trim()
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
    // A made-up name may become the server's own, where the host takes the field.
    const generatedName = !props.preset && url && namesFromServer
    void botToolAdd
      .request(
        props.client,
        { botId: props.bot.id, source: typed, name, ...(generatedName ? { generatedName } : {}) },
        { failWhenDisconnected: true }
      )
      .then((response) => props.onAdded(botToolAdd.interpret(response).tool))
      .catch((caught: unknown) => {
        setSaving(false)
        setError(caught instanceof Error ? caught.message : String(caught))
      })
  }
  return (
    <>
      <SheetHeader
        title={t('bots.tools.add', 'Add a tool')}
        subtitle={`${botAgentLabel(props.bot.agent)} · ${props.hostName}`}
        leading={{ label: t('common.cancel', 'Cancel'), onPress: props.onCancel, disabled: saving }}
        trailing={{
          label: t('bots.tools.addButton', 'Add'),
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
