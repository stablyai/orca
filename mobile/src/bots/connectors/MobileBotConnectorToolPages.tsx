// Connectors' tool-app pages: an app's own page (Settings › Tools' tool page), and Add by URL, which
// opens the new app's page once added, on its sign-in when it has one.
import { useEffect, type ReactNode } from 'react'
import { BOTS_TOOLS_SERVER_NAME_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useOptionalRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import type { PhoneBot } from '../host-bots-operations'
import { MobileBotAddToolPage } from '../tools/MobileBotAddToolPage'
import { MobileBotEditToolPage } from '../tools/MobileBotEditToolPage'
import { MobileBotToolPage } from '../tools/MobileBotToolPage'
import { openedOwnTool } from '../tools/bot-tool-operations'
import type { useBotToolsPage } from '../tools/use-bot-tools-page'
import type { ConnectorPage } from './connector-pages'

export function MobileBotConnectorToolPages(props: {
  page: Extract<ConnectorPage, { kind: 'tool' | 'add-tool' }>
  setPage: (page: ConnectorPage) => void
  client: RpcClient | null
  bot: PhoneBot
  tools: ReturnType<typeof useBotToolsPage>
  hostName: string
  online: boolean
  banner: ReactNode
  showToast: (message: string, durationMs?: number) => void
}) {
  const { page, setPage, tools } = props
  // An older host's strict update refuses an id, so only one that takes ids gets it.
  const toolIds = useOptionalRouteCapability(BOTS_TOOLS_SERVER_NAME_RUNTIME_CAPABILITY)
  // Names the host would refuse: the bot's own tools (besides the one being renamed) and its owner's
  // own servers; a plugin's don't clash.
  const takenNames = (besides?: string) =>
    new Set([
      ...(tools.tools?.own ?? []).map((entry) => entry.name).filter((name) => name !== besides),
      ...(tools.tools?.inherited ?? []).filter((entry) => !entry.plugin).map((entry) => entry.name)
    ])
  const tool = page.kind === 'tool' ? openedOwnTool(tools.tools?.own ?? [], page) : undefined
  // An app removed (here or elsewhere) goes back to the list.
  const gone = page.kind === 'tool' && tools.tools !== null && !tool
  useEffect(() => {
    if (gone) {
      setPage({ kind: 'list' })
    }
  }, [gone, setPage])
  if (page.kind === 'add-tool') {
    return (
      <MobileBotAddToolPage
        client={props.client}
        bot={props.bot}
        taken={takenNames()}
        preset={page.preset}
        hostName={props.hostName}
        online={props.online}
        banner={props.banner}
        onCancel={() => setPage(page.from)}
        onAdded={async (added) => {
          // Read first, so the new app's page opens straight from Add.
          await tools.reread(true)
          setPage({
            kind: 'tool',
            name: added.name,
            id: added.id,
            signIn: added.signIn !== undefined
          })
        }}
      />
    )
  }
  if (!tool) {
    return null
  }
  if (page.editing) {
    return (
      <MobileBotEditToolPage
        client={props.client}
        bot={props.bot}
        name={tool.name}
        id={toolIds ? tool.id : undefined}
        taken={takenNames(tool.name)}
        hostName={props.hostName}
        online={props.online}
        banner={props.banner}
        onCancel={() => setPage({ kind: 'tool', name: tool.name, id: tool.id, signIn: false })}
        onSaved={async (saved) => {
          await tools.reread(true)
          setPage({ kind: 'tool', name: saved.name, id: saved.id, signIn: false })
        }}
      />
    )
  }
  return (
    <MobileBotToolPage
      client={props.client}
      bot={props.bot}
      tool={tool}
      problem={tools.problems?.[tool.name]}
      checking={tools.problems === null}
      signInFirst={page.signIn}
      hostName={props.hostName}
      online={props.online}
      banner={props.banner}
      onBack={() => setPage({ kind: 'list' })}
      onChanged={(recheck) => void tools.reread(recheck)}
      onCheckAgain={tools.checkAgain}
      onEdit={() =>
        setPage({ kind: 'tool', name: tool.name, id: tool.id, signIn: false, editing: true })
      }
      showToast={props.showToast}
    />
  )
}
