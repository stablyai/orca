import type { MobileBotGroupEditor } from '../../bots/use-mobile-bot-group-editor'
import type { HostScreenController } from '../use-host-screen-controller'
export type HostWorkspaceListProps = {
  botGroupEditor: MobileBotGroupEditor
  controller: HostScreenController
  /** The bottom bar floats over the list's end; rows pad by it so the last one stays reachable. */
  bottomBarHeight: number
}
