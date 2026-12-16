// A closed shadow root can hide the native scroller. Match input to actual transcript movement
// in either order because the document handshake can arrive after the compositor scrolls.
export function trackMcpAppWheel(frame: HTMLIFrameElement, forward: (delta: number) => void) {
  const transcript = frame.closest('[data-native-chat-scroll]')
  let top = transcript?.scrollTop ?? 0
  const maxLagMs = 100
  let movement = 0
  let movedAt = 0
  let wheel = 0
  let inputAt = 0
  function match() {
    if (wheel * movement > 0 && movedAt >= inputAt && movedAt - inputAt <= maxLagMs) {
      const delta = wheel
      wheel = 0
      movement = 0
      forward(delta)
    }
  }
  function scroll(event: Event) {
    if (transcript) {
      movement = transcript.scrollTop - top
      top = transcript.scrollTop
      movedAt = performance.timeOrigin + event.timeStamp
      match()
    }
  }
  transcript?.addEventListener('scroll', scroll)
  return {
    report(delta: number, at: number) {
      wheel = delta
      inputAt = at
      match()
    },
    dispose() {
      transcript?.removeEventListener('scroll', scroll)
    }
  }
}
