// Kick off switch-on renderer layout bundle preload before App and store modules evaluate.
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { preloadRendererLayoutOwner } from './renderer-layout-owner-slot'

if (ORCA_LAYOUT_OWNER_IS_MAIN) {
  void preloadRendererLayoutOwner()
}
