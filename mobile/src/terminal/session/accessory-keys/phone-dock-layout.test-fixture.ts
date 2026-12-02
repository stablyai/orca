import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { Dimensions } from 'react-native'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { NO_STICKY_MODIFIERS } from '../../key-input/terminal-sticky-modifiers'
import { MobileSessionAccessoryKeys } from './MobileSessionAccessoryKeys'
import { phoneDockHeight } from './phone-dock-geometry'

const root = document.getElementById('root')!
Object.assign(Dimensions.get('window'), { fontScale: Number(root.dataset.fontScale) })

const controller: Pick<
  MobileSessionController,
  | 'activeHandle'
  | 'activeHandleRef'
  | 'activeSessionTab'
  | 'canPaste'
  | 'canSend'
  | 'cancelAccessoryRepeat'
  | 'customKeys'
  | 'dockKeys'
  | 'insets'
  | 'isAttaching'
  | 'isAttachmentBusy'
  | 'smartRailEnabled'
  | 'stopAccessoryRepeat'
  | 'terminalModes'
  | 'terminals'
  | 'visibleBuiltInAccessoryKeys'
> = {
  activeHandle: 'seeded',
  activeHandleRef: { current: 'seeded' },
  activeSessionTab: null,
  canPaste: false,
  canSend: true,
  cancelAccessoryRepeat: () => {},
  customKeys: [],
  dockKeys: {
    modifiers: NO_STICKY_MODIFIERS,
    chordInput: () => null,
    takeModifiers: () => NO_STICKY_MODIFIERS,
    tapModifier: () => {},
    sendKey: () => {},
    interceptTypedCharacter: () => false
  },
  insets: { top: 0, bottom: 0, left: 0, right: 0 },
  isAttaching: false,
  isAttachmentBusy: false,
  smartRailEnabled: false,
  stopAccessoryRepeat: () => {},
  terminalModes: new Map(),
  terminals: [],
  visibleBuiltInAccessoryKeys: []
}

createRoot(root).render(
  createElement(MobileSessionAccessoryKeys, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture provides every field these controls read at rest; this test only scrolls and inspects geometry.
    controller: controller as MobileSessionController,
    variant: 'phoneBar',
    dockHeight: phoneDockHeight({ terminalHeight: 343, keyboardLift: 0, metrics: undefined })
  })
)
