import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  NativeChatPickerItem,
  NativeChatSkillDiscoverySnapshot
} from '../../../../../../src/shared/native-chat/input/composer/native-chat-picker-items'
import type { NativeChatPickerMostUsed } from '../../../../../../src/shared/native-chat/input/composer/native-chat-picker-top-section'
import {
  findNativeChatPickerUseRow,
  leadingNativeChatPickerToken,
  takeCountedNativeChatToken,
  type NativeChatPickerCatalog,
  type NativeChatPickerUseSource
} from '../../../../../../src/shared/native-chat/input/composer/native-chat-picker-use-lookup'
import { nativeChatPickerUseTarget } from '../../../../../../src/shared/native-chat/input/composer/native-chat-picker-uses'
import {
  latestMobileNativeChatMostUsed,
  recordMobileNativeChatUse,
  refreshMobileNativeChatMostUsed
} from './mobile-native-chat-most-used-client'
import type { MobileNativeChatMostUsedSource } from './mobile-native-chat-most-used-context'
import type { MobileNativeChatMostUsedReply } from './mobile-native-chat-most-used-reply'
import type { MobileNativeChatSkillScan } from '../skills/use-mobile-native-chat-skills'

/** A use read before its action runs; exactly one call follows, once the outcome is known. */
export type MobileNativeChatUseCapture = { record: () => void; refuse: () => void }

const NO_USE: MobileNativeChatUseCapture = { record: () => {}, refuse: () => {} }

/** Counts a send only once it is accepted; any other end puts the use back. */
export async function sendCountingMobileNativeChatUse(
  use: MobileNativeChatUseCapture | null,
  send: () => boolean | Promise<boolean>
): Promise<boolean> {
  let accepted: boolean
  try {
    accepted = await send()
  } catch (error) {
    use?.refuse()
    throw error
  }
  if (accepted) {
    use?.record()
  } else {
    use?.refuse()
  }
  return accepted
}

type Client = MobileNativeChatMostUsedSource['client']
type Skills = NativeChatSkillDiscoverySnapshot['skills']
type CanUse = NativeChatPickerMostUsed['canUse']
type Snapshot = {
  reply: MobileNativeChatMostUsedReply | null | undefined
  now: number
  canUse: CanUse
}

/** What an open menu ranks its Top section with, fixed until it closes so rows never move under
 *  the finger; undefined shows none. */
export function useMobileNativeChatMostUsed(
  source: MobileNativeChatMostUsedSource | null,
  open: boolean,
  canUse: CanUse
): NativeChatPickerMostUsed | undefined {
  const client = source?.client ?? null
  const workspaceId = source?.workspaceId ?? null
  // Set while rendering, so the menu's first paint already includes Top.
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  if (open !== (snapshot !== null)) {
    setSnapshot(open ? readSnapshot(client, canUse) : null)
  }
  // A read fails while the computer is still connecting, so each connection reads again.
  useEffect(() => {
    if (!client) {
      return
    }
    void refreshMobileNativeChatMostUsed(client)
    return client.onStateChange((state) => {
      if (state === 'connected') {
        void refreshMobileNativeChatMostUsed(client)
      }
    })
  }, [client])
  // For the next opening: another device may have used something since.
  useEffect(() => {
    if (client && open) {
      void refreshMobileNativeChatMostUsed(client)
    }
  }, [client, open])
  return useMemo(
    () =>
      snapshot?.reply
        ? { ...snapshot.reply, now: snapshot.now, workspaceId, canUse: snapshot.canUse }
        : undefined,
    [snapshot, workspaceId]
  )
}

/** Counts uses on the paired computer, only while it shows the Top section. */
export function useMobileNativeChatUseRecording(
  args: Omit<NativeChatPickerCatalog, 'agent'> & {
    agent: string | null
    source: MobileNativeChatMostUsedSource | null
    draftScope: string
  }
): {
  capturePick: (item: NativeChatPickerItem) => MobileNativeChatUseCapture
  /** Counts the `/name` or `$name` a sent draft starts with, unless picking it already did. */
  captureTypedUse: (draft: string) => MobileNativeChatUseCapture
} {
  const { agent, agentCommands, sessionSkills, acceptsCommandText, source, draftScope } = args
  const client = source?.client ?? null
  const workspaceId = source?.workspaceId ?? null
  const scan = source?.scanSkills ?? null
  const scope = `${agent}\0${workspaceId}`
  const live = useRef({ scan, scope })
  // Uses made before the host said whether it scans skills.
  const waiting = useRef<{ scope: string; settle: (scan: MobileNativeChatSkillScan) => void }[]>([])
  useLayoutEffect(() => {
    live.current = { scan, scope }
    if (scan) {
      for (const use of waiting.current.splice(0)) {
        if (use.scope === scope) {
          use.settle(scan)
        }
      }
    }
  }, [scan, scope])

  const capture = useCallback(
    (used: NativeChatPickerUseSource): MobileNativeChatUseCapture => {
      if (!client || !agent || latestMobileNativeChatMostUsed(client) === null) {
        return NO_USE
      }
      const catalog = { agent, agentCommands, sessionSkills, acceptsCommandText }
      const count = (row: NativeChatPickerItem | null): void => {
        if (row) {
          void recordMobileNativeChatUse(client, nativeChatPickerUseTarget(row, workspaceId))
        }
      }
      // A name's kind and project are known only once the skill scan settles.
      const settle = async (scanSkills: MobileNativeChatSkillScan): Promise<void> => {
        const skills = await scanSkills().catch((): Skills => [])
        count(findNativeChatPickerUseRow(catalog, skills, used))
      }
      const record = (): void => {
        const unscanned = findNativeChatPickerUseRow(catalog, [], used)
        const known = scan ?? (live.current.scope === scope ? live.current.scan : null)
        if (unscanned?.kind === 'command' && unscanned.orcaOwned) {
          count(unscanned)
        } else if (known) {
          void settle(known)
        } else if (live.current.scope === scope) {
          waiting.current.push({ scope, settle })
        }
      }
      return { record, refuse: () => {} }
    },
    [agent, agentCommands, client, acceptsCommandText, scan, scope, sessionSkills, workspaceId]
  )
  const capturePick = useCallback((item: NativeChatPickerItem) => capture({ item }), [capture])
  const captureTypedUse = useCallback(
    (draft: string): MobileNativeChatUseCapture => {
      const typedToken = leadingNativeChatPickerToken(draft)
      if (!typedToken) {
        return NO_USE
      }
      const putBack = takeCountedNativeChatToken(draftScope, typedToken)
      return putBack ? { record: () => {}, refuse: putBack } : capture({ typedToken })
    },
    [capture, draftScope]
  )
  return { capturePick, captureTypedUse }
}

function readSnapshot(client: Client, canUse: CanUse): Snapshot {
  return {
    reply: client ? latestMobileNativeChatMostUsed(client) : null,
    now: Date.now(),
    canUse
  }
}
