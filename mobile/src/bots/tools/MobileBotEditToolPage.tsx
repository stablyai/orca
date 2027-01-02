// Edit a tool from the phone: the desktop's Edit tool dialog (BotToolEditor) as one grouped list whose
// rows open a page per value, saved with bots.tools.update. Saved header and variable values never
// reach the phone, only their names.
import { useContext, useEffect, useState, type ReactNode } from 'react'
import type { BotToolDetails } from '#shared/bot-tools'
import {
  botToolDraftError,
  botToolDraftInput,
  draftFromServer,
  type BotToolDraft
} from '#shared/bots/tools/bot-tool-draft'
import { ListRow } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { toolChangeErrorText } from '../core/bot-failure-message'
import { useBotAgentLabel } from '../core/mobile-bot-sheet-copy'
import { BotHostConnectedContext } from '../panel/bot-host-connected'
import { useBotDraftBack } from '../settings/use-bot-draft-back'
import {
  botToolContextRead,
  botToolDetailsRead,
  botToolUpdate,
  type PhoneOwnTool
} from './bot-tool-operations'
import type { ToolsBot } from './bot-tool-words'
import { MobileBotToolValuePage } from './MobileBotToolValuePage'
import { PushLevels } from '../../components/bottom-drawer/BottomDrawer'
import {
  BotToolArgumentPage,
  BotToolNamePage,
  BotToolSecretPage
} from './MobileBotToolDraftValuePages'
import { BotToolValueRows, type BotToolValue } from './MobileBotToolValueRows'

const asSaved = (draft: BotToolDraft) => JSON.stringify(botToolDraftInput(draft))

type Loaded = { platform: NodeJS.Platform; saved: BotToolDetails }
export function MobileBotEditToolPage(props: {
  client: RpcClient | null
  bot: ToolsBot
  name: string
  /** The bot's other tool names, so a rename stays free. */
  taken: ReadonlySet<string>
  hostName: string
  online: boolean
  banner: ReactNode
  onCancel: () => void
  onSaved: (tool: PhoneOwnTool) => Promise<void>
}) {
  const t = useMobileTranslation()
  const { client, bot, name } = props
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [draft, setDraft] = useState<BotToolDraft | null>(null)
  const [sub, setSub] = useState<BotToolValue | null>(null)
  const [readError, setReadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const guard = useBotDraftBack(
    Boolean(draft && loaded && asSaved(draft) !== asSaved(draftFromServer(loaded.saved.server))),
    saving,
    t('bots.tools.editTitle', 'Edit tool'),
    props.onCancel,
    sub ? () => setSub(null) : undefined
  )
  const cancel = () => {
    if (!guard.back() && !saving) {
      props.onCancel()
    }
    return true
  }
  useBackClaim(cancel)
  // Read again when the host comes back if the first read never landed.
  const needsRead = useContext(BotHostConnectedContext) && loaded === null
  useEffect(() => {
    if (!client || !needsRead) {
      return
    }
    let live = true
    setReadError(null)
    void Promise.all([
      botToolContextRead.request(client, { botId: bot.id }),
      botToolDetailsRead.request(client, { botId: bot.id, name })
    ])
      .then(([contextResponse, detailsResponse]) => {
        const context = botToolContextRead.interpret(contextResponse)
        const saved: BotToolDetails = botToolDetailsRead.interpret(detailsResponse)
        if (live) {
          setLoaded({ platform: context.platform, saved })
          setDraft(draftFromServer(saved.server))
        }
      })
      .catch((caught: unknown) => live && setReadError(toolChangeErrorText(caught)))
    return () => {
      live = false
    }
  }, [client, bot.id, name, needsRead])
  const invalid =
    draft && loaded ? botToolDraftError(draft, loaded.platform, t, loaded.saved) : null
  const save = () => {
    if (!client || !draft || !loaded || saving || invalid || !props.online) {
      return
    }
    setSaving(true)
    setError(null)
    void botToolUpdate
      .request(
        client,
        { botId: bot.id, name, version: loaded.saved.version, config: botToolDraftInput(draft) },
        { failWhenDisconnected: true }
      )
      .then((response) => props.onSaved(botToolUpdate.interpret(response).tool))
      .catch((caught: unknown) => {
        setSaving(false)
        setError(toolChangeErrorText(caught))
      })
  }
  const agentName = useBotAgentLabel(bot.agent)
  const header = (
    <SheetHeader
      title={t('bots.tools.editTitle', 'Edit tool')}
      subtitle={`${agentName} · ${props.hostName}`}
      leading={{
        label: t('common.cancel', 'Cancel'),
        symbol: 'close',
        onPress: cancel,
        disabled: saving
      }}
      trailing={{
        label: t('bots.tools.save', 'Save'),
        symbol: 'check',
        onPress: save,
        disabled: !draft || Boolean(invalid) || !props.online,
        busy: saving
      }}
    />
  )
  // Each field's page slides in over the tool's Edit page.
  const levelNode = (): ReactNode => {
    if (!draft || !loaded) {
      return (
        <>
          {header}
          {props.banner}
          <SettingsNote error={readError !== null}>
            {readError ?? t('bots.tools.reading', 'Reading tool details…')}
          </SettingsNote>
        </>
      )
    }
    const patch = (changes: Partial<BotToolDraft>) => {
      setDraft({ ...draft, ...changes })
      setError(null)
      setSub(null)
    }
    const url = draft.mode === 'url'
    const secrets = url ? draft.headers : draft.env
    const urlLabel = t('bots.tools.urlMode', 'Connect to a URL')
    const commandLabel = t('bots.tools.commandMode', 'Run a command')
    const close = () => setSub(null)
    if (sub?.kind === 'type') {
      return (
        <>
          <SheetHeader
            title={t('bots.tools.serverType', 'Server type')}
            onBack={{ label: t('bots.tools.editTitle', 'Edit tool'), onPress: close }}
          />
          <SettingsSection first radioGroup>
            <ListRow title={urlLabel} selected={url} onPress={() => patch({ mode: 'url' })} />
            <ListRow
              title={commandLabel}
              selected={!url}
              onPress={() => patch({ mode: 'command' })}
            />
          </SettingsSection>
        </>
      )
    }
    if (sub?.kind === 'name') {
      return (
        <BotToolNamePage
          name={draft.name}
          taken={props.taken}
          onCancel={close}
          onDone={(name) => patch({ name })}
        />
      )
    }
    if (sub?.kind === 'url' || sub?.kind === 'command') {
      const label =
        sub.kind === 'url'
          ? t('bots.tools.url', 'Server URL')
          : t('bots.tools.executable', 'Executable')
      return (
        <MobileBotToolValuePage
          title={label}
          initial={[sub.kind === 'url' ? draft.url : draft.command]}
          fields={() => [
            {
              label,
              url: sub.kind === 'url',
              placeholder:
                sub.kind === 'url'
                  ? t('bots.tools.urlPlaceholder', 'https://example.com/mcp')
                  : t('bots.tools.commandPlaceholder', 'npx')
            }
          ]}
          onCancel={close}
          onDone={([next]) => patch(sub.kind === 'url' ? { url: next } : { command: next })}
        />
      )
    }
    if (sub?.kind === 'arg') {
      return (
        <BotToolArgumentPage
          args={draft.args}
          index={sub.index}
          onCancel={close}
          onDone={(args) => patch({ args })}
        />
      )
    }
    if (sub?.kind === 'secret') {
      return (
        <BotToolSecretPage
          kind={url ? 'header' : 'env'}
          secrets={secrets}
          index={sub.index}
          onCancel={close}
          onDone={(rows) => patch(url ? { headers: rows } : { env: rows })}
        />
      )
    }
    return (
      <>
        {guard.prompt}
        {header}
        {props.banner}
        <BotToolValueRows
          draft={draft}
          typeLabel={url ? urlLabel : commandLabel}
          editable={!saving}
          onOpen={setSub}
        />
        {error || invalid ? (
          <SettingsNote error>{error ?? invalid}</SettingsNote>
        ) : url ? null : (
          <SettingsNote>{t('bots.tools.trust', 'Only add software you trust.')}</SettingsNote>
        )}
      </>
    )
  }
  return (
    <PushLevels
      level={sub ? `${sub.kind}:${'index' in sub ? sub.index : ''}` : 'edit'}
      depth={sub ? 1 : 0}
    >
      {levelNode()}
    </PushLevels>
  )
}
