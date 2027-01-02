import type { SourcePage } from '../source-selection/mobile-smart-source-modes'
import type { RefObject } from 'react'
import { Keyboard } from 'react-native'
import type { AddProjectFlow } from '../../project-admission/use-add-project-flow'
import {
  isAddProjectView,
  type useNewWorktreeDrawerNavigation
} from '../creation/modal/use-new-worktree-drawer-navigation'
import type { MobileComposerSource } from '../source-selection/use-mobile-composer-source'
import type { LauncherDictation } from './launcher-dictation'
import type { useLauncherPlace } from './use-launcher-place'

export type LauncherView = 'project' | 'place' | 'parent' | 'details' | 'runTarget' | 'agent'

/** Where the box leads and how its picked issue, PR or branch comes and goes. Leaving drops the last error. */
export function launcherNavigation(args: {
  navigation: Pick<
    ReturnType<typeof useNewWorktreeDrawerNavigation>,
    'transitionDrawer' | 'openSourceDrawer' | 'closeSourceDrawer'
  >
  placement: Pick<ReturnType<typeof useLauncherPlace>, 'choose' | 'parent'>
  composer: Pick<MobileComposerSource, 'handleClearSmartNameSelection'>
  setError: (error: string) => void
}) {
  const { navigation, placement, composer, setError } = args
  return {
    openView: (view: LauncherView) => {
      // A search takes the keyboard over; the rest open without a field.
      if (view !== 'project' && view !== 'place' && view !== 'parent') {
        Keyboard.dismiss()
      }
      setError('')
      navigation.transitionDrawer(view)
    },
    openSource: (from: 'form' | 'details', page?: SourcePage) => {
      setError('')
      navigation.openSourceDrawer(from, page)
    },
    closeSource: (picked?: 'name' | 'source') => {
      if (picked === 'name' && !placement.parent) {
        // A name is for a new workspace, so it takes over from a picked one.
        placement.choose(null)
      }
      navigation.closeSourceDrawer()
    },
    clearSource: () => {
      setError('')
      composer.handleClearSmartNameSelection()
    }
  }
}

/** What Back closes inside the agent sheet; null on its first page. */
export type LauncherPickerBack = RefObject<(() => void) | null>

/** Back closes one thing at a time: what is being said, then a menu, then a sheet, then the launcher. */
export function closeLauncherTop(args: {
  navigation: Pick<
    ReturnType<typeof useNewWorktreeDrawerNavigation>,
    'drawerView' | 'transitionDrawer'
  >
  addFlow: Pick<AddProjectFlow<undefined>, 'page' | 'back'>
  /** Null while no menu is open. */
  closeMenu: (() => void) | null
  dictation: Pick<LauncherDictation, 'busy' | 'stop' | 'setup'>
  agentBack: LauncherPickerBack
  closeSource: () => void
  closeSetupTrust: () => void
  /** Null while a task is being sent. */
  closeForm: (() => void) | null
}): void {
  const { navigation, addFlow, dictation } = args
  const view = navigation.drawerView
  if (dictation.setup.shown) {
    dictation.setup.close()
  } else if (dictation.busy) {
    dictation.stop()
  } else if (args.closeMenu) {
    args.closeMenu()
  } else if (view === 'form') {
    args.closeForm?.()
  } else if (view === 'source') {
    args.closeSource()
  } else if (view === 'agent' && args.agentBack.current) {
    args.agentBack.current()
  } else if (view === 'trust') {
    args.closeSetupTrust()
  } else if (isAddProjectView(view) && addFlow.page) {
    addFlow.back(addFlow.page)
  } else if (view !== 'transition') {
    // Back must not replace a queued trust review for a workspace already created.
    navigation.transitionDrawer('form')
  }
}
