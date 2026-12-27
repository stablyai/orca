import { createContext } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { MobileNativeChatSkillScan } from '../skills/use-mobile-native-chat-skills'

/** Whose counts a chat's `/` menu shows and adds to. */
export type MobileNativeChatMostUsedSource = {
  /** The paired computer, also when a server runs the workspace. */
  client: RpcClient | null
  workspaceId: string
  /** Tells a used name's kind and project; null until the host says whether it scans. */
  scanSkills: MobileNativeChatSkillScan | null
}

/** Null where a composer has no Top section, such as a bot group room. */
export const MobileNativeChatMostUsedContext = createContext<MobileNativeChatMostUsedSource | null>(
  null
)
