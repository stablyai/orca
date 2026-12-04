import { createContext, useContext } from 'react'
import type { OrcaUiComponent } from '../../../../../src/shared/native-chat/cards/orca-ui-catalog'
import type { OrcaUiScope } from '../../../../../src/shared/native-chat/cards/orca-ui-resolve'
import type { OrcaUiJson } from '../../../../../src/shared/native-chat/cards/orca-ui-data-model'

/** What every component in one drawn surface reads: its data, how to write it, how to act. */
export type MobileNativeChatCardRender = {
  components: ReadonlyMap<string, OrcaUiComponent>
  /** Missing children are still streaming (placeholders) rather than errors. */
  streaming: boolean
  write: (segments: readonly string[], value: OrcaUiJson | undefined) => void
  /** A tap on a component with an action; null where the card can't send. */
  act: ((component: OrcaUiComponent, scope: OrcaUiScope, label: string) => void) | null
  sending: boolean
}

export const MobileNativeChatCardRenderContext = createContext<MobileNativeChatCardRender | null>(
  null
)

export function useMobileNativeChatCardRender(): MobileNativeChatCardRender {
  const render = useContext(MobileNativeChatCardRenderContext)
  if (!render) {
    throw new Error('A card component rendered outside its surface')
  }
  return render
}

export type MobileNativeChatCardNodeProps = { component: OrcaUiComponent; scope: OrcaUiScope }

/** Orca's chart colors (--chart-1..5), the same in light and dark. */
export const MOBILE_NATIVE_CHAT_CHART_COLORS = [
  '#8ec5ff',
  '#2b7fff',
  '#155dfc',
  '#1447e6',
  '#193cb8'
] as const
