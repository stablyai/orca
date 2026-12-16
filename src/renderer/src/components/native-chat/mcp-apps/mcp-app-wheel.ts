// A closed shadow root can hide the native scroller. Match input to actual transcript movement
// in either order because the document handshake can arrive after the compositor scrolls.
export function trackMcpAppScroll(
  frame: HTMLIFrameElement,
  forward: (delta: number, touch: boolean) => void
) {
  const transcript = frame.closest('[data-native-chat-scroll]')
  let top = transcript?.scrollTop ?? 0
  const maxLagMs = 100
  let movement = 0
  let movedAt = 0
  let input = 0
  let touch = false
  let inputAt = 0
  function match() {
    if (input * movement > 0 && movedAt >= inputAt && movedAt - inputAt <= maxLagMs) {
      const delta = input
      input = 0
      movement = 0
      forward(delta, touch)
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
    report(delta: number, at: number, isTouch: boolean, edge: boolean) {
      if (edge && delta < 0 && transcript && transcript.scrollTop <= 0) {
        input = movement = 0
        forward(delta, isTouch)
        return
      }
      input = delta
      touch = isTouch
      inputAt = at
      match()
    },
    dispose() {
      transcript?.removeEventListener('scroll', scroll)
    }
  }
}
