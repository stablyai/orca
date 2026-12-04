import { createContext, useContext } from 'react'
import type { OrcaUiComponent } from '../../../../../../shared/native-chat/cards/orca-ui-catalog'
import type { OrcaUiScope } from '../../../../../../shared/native-chat/cards/orca-ui-resolve'
import type { OrcaUiJson } from '../../../../../../shared/native-chat/cards/orca-ui-data-model'

/** What every component in one drawn surface reads: its data, how to write it, how to act. */
export type NativeChatCardRender = {
  surfaceId: string
  components: ReadonlyMap<string, OrcaUiComponent>
  /** Missing children are still streaming (placeholders) rather than errors. */
  streaming: boolean
  /** Writes an input's value at an absolute data path. */
  write: (segments: readonly string[], value: OrcaUiJson | undefined) => void
  /** A click on a component with an action; null where the card can't send (read-only copies). */
  act:
    | ((
        component: OrcaUiComponent,
        scope: OrcaUiScope,
        label: string,
        event: React.MouseEvent<HTMLElement>
      ) => void)
    | null
  sending: boolean
}

export const NativeChatCardRenderContext = createContext<NativeChatCardRender | null>(null)

export function useNativeChatCardRender(): NativeChatCardRender {
  const render = useContext(NativeChatCardRenderContext)
  if (!render) {
    throw new Error('A card component rendered outside its surface')
  }
  return render
}

/** Props every catalog component's drawing gets. */
export type NativeChatCardNodeProps = { component: OrcaUiComponent; scope: OrcaUiScope }
