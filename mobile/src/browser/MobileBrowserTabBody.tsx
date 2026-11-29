import { useState, type ComponentProps } from 'react'
import { View } from 'react-native'
import { MobileNativeDocPreview } from '../files/preview/documents/MobileNativeDocPreview'
import { useWorkspaceDocPreview } from '../files/preview/documents/use-workspace-doc-preview'
import type {
  MobileDocPreviewBridge,
  MobileDocPreviewSource
} from '../mobile-web-shell/bridge/native-capabilities/bridge-doc-preview-verb'
import { MobileBrowserPane } from './MobileBrowserPane'
import { MobileBrowserClientHostState } from './pane-view/MobileBrowserClientHostState'
import { MobileBrowserDocumentToolbar } from './pane-view/MobileBrowserDocumentToolbar'
import { mobileBrowserDocumentPath } from './pane-view/browser-url'

type Props = ComponentProps<typeof MobileBrowserPane> & {
  worktreePath?: string | null
  startInSharedDesktop?: boolean
}

export function MobileBrowserTabBody(props: Props) {
  const { tab, worktreeId, worktreePath } = props
  const { bridge, executionHost } = useWorkspaceDocPreview()
  if (tab.clientHost) {
    return (
      <MobileBrowserClientHostState
        clientHost={tab.clientHost}
        url={tab.url}
        bottomInset={props.bottomInset}
      />
    )
  }
  const entryRelativePath =
    bridge && !props.bare ? mobileBrowserDocumentPath(tab.url, worktreePath) : null
  if (!bridge || !entryRelativePath) {
    return <MobileBrowserPane {...props} />
  }
  return (
    <MobileBrowserDocumentPane
      key={JSON.stringify([worktreeId, tab.browserPageId, entryRelativePath])}
      pane={props}
      bridge={bridge}
      source={{ worktreeId, entryRelativePath, executionHost }}
    />
  )
}

function MobileBrowserDocumentPane({
  pane,
  bridge,
  source
}: {
  pane: Props
  bridge: MobileDocPreviewBridge
  source: MobileDocPreviewSource
}) {
  const [shared, setShared] = useState(pane.startInSharedDesktop === true)
  return shared ? (
    <MobileBrowserPane
      {...pane}
      documentToolbar={<MobileBrowserDocumentToolbar shared onToggle={() => setShared(false)} />}
    />
  ) : (
    <MobileNativeDocPreview
      bridge={bridge}
      source={source}
      locationSuffix={pane.tab.url.match(/[?#].*$/)?.[0]}
      renderPreview={(preview) => (
        <View style={{ flex: 1, paddingBottom: pane.bottomInset }}>
          <MobileBrowserDocumentToolbar shared={false} onToggle={() => setShared(true)} />
          {preview}
        </View>
      )}
      fallback={() => <MobileBrowserPane {...pane} />}
    />
  )
}
