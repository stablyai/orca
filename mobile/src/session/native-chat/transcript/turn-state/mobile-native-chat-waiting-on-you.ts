import { createContext } from 'react'

/** A question, ask or permission is waiting on the person: the live turn line says so instead of
 *  counting up as if the agent were still working. */
export const MobileNativeChatWaitingOnYouContext = createContext(false)
