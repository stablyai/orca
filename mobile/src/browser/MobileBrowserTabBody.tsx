import { useState, type ComponentProps } from 'react'
import { View } from 'react-native'
import { MobileNativeDocPreview } from '../files/preview/documents/MobileNativeDocPreview'
import { useWorkspaceDocPreview } from '../files/preview/documents/use-workspace-doc-preview'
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
  const [shared, setShared] = useState(props.startInSharedDesktop === true)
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
  const desktop = (
    // Keep imperative frame refs tied to the underlying desktop page.
    <MobileBrowserPane
      key={tab.browserPageId}
      {...props}
      documentToolbar={
        entryRelativePath && shared ? (
          <MobileBrowserDocumentToolbar shared onToggle={() => setShared(false)} />
        ) : (
          props.documentToolbar
        )
      }
    />
  )
  if (!bridge || !entryRelativePath || shared) {
    return desktop
  }
  return (
    <MobileNativeDocPreview
      bridge={bridge}
      source={{ worktreeId, entryRelativePath, executionHost }}
      locationSuffix={tab.url.match(/[?#].*$/)?.[0]}
      renderPreview={(preview) => (
        <View style={{ flex: 1, paddingBottom: props.bottomInset }}>
          <MobileBrowserDocumentToolbar shared={false} onToggle={() => setShared(true)} />
          {preview}
        </View>
      )}
      fallback={() => desktop}
    />
  )
}
