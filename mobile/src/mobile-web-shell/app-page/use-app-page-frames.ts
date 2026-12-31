import { useRef } from 'react'
import { readComputerFrame } from '../bridge/app-page/computer-frames'
import type { BridgeHost } from '../host-bridge/bridge-host-contract'
import type { ComputerBridges } from './computer-bridges'

/** Takes each of the page's messages to the app's own bridge or to the computer it names. */
export function useAppPageFrames() {
  const hostRef = useRef<BridgeHost | null>(null)
  const computersRef = useRef<ComputerBridges | null>(null)
  // What the page said before the stored values were in: its ready, and more from one already drawing.
  const earlyFramesRef = useRef<string[]>([])
  const receiveRef = useRef((json: string): void => {
    const tagged = readComputerFrame(json)
    if (hostRef.current === null) {
      earlyFramesRef.current.push(json)
    } else if (tagged === null) {
      hostRef.current.receive(json)
    } else if (tagged !== 'malformed') {
      computersRef.current?.receive(tagged)
    }
  })
  return { hostRef, computersRef, earlyFramesRef, receiveRef }
}
