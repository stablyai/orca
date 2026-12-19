import { memo, type ComponentProps } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { NativeChatModFooter } from '../../mod-panes/NativeChatModFooter'
import { NativeChatComposerWorkspace } from './NativeChatComposerWorkspace'

export const NativeChatComposerDetails = memo(function NativeChatComposerDetails(
  props: ComponentProps<typeof NativeChatComposerWorkspace>
): React.JSX.Element {
  const shown = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatComposerDetails === true
  )
  return (
    <NativeChatModFooter isWorking={props.isWorking}>
      {shown ? <NativeChatComposerWorkspace {...props} /> : null}
    </NativeChatModFooter>
  )
})
