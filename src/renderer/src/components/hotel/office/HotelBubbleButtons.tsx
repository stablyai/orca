import { forwardRef, useImperativeHandle, useRef } from 'react'
import type { HotelMailExchange } from '../model/hotel-mail'
import type { HotelHitBox } from './hotel-scene'

export type HotelBubbleButtonsHandle = {
  /** Move each exchange's button over the bubble the last frame drew; hide any not drawn or out of
   *  view, so no focusable button is ever somewhere it cannot be seen. */
  place: (hits: readonly HotelHitBox[], view: { width: number; height: number }) => void
}

type Props = {
  exchanges: readonly HotelMailExchange[]
  labelFor: (exchange: HotelMailExchange) => string
  onSelect: (id: string) => void
}

/** Real buttons over the canvas's mail bubbles, so a bubble is clickable, focusable and named. */
export const HotelBubbleButtons = forwardRef<HotelBubbleButtonsHandle, Props>(
  function HotelBubbleButtons({ exchanges, labelFor, onSelect }, ref): React.JSX.Element {
    const buttons = useRef(new Map<string, HTMLButtonElement>())
    useImperativeHandle(ref, () => ({
      place: (hits, view) => {
        const byId = new Map(
          hits
            .filter(
              (hit) =>
                hit.kind === 'exchange' &&
                hit.x >= 0 &&
                hit.y >= 0 &&
                hit.x + hit.w <= view.width &&
                hit.y + hit.h <= view.height
            )
            .map((hit) => [hit.key, hit])
        )
        for (const [id, button] of buttons.current) {
          const hit = byId.get(id)
          button.hidden = !hit
          if (hit) {
            button.style.transform = `translate(${hit.x - 2}px, ${hit.y - 2}px)`
            button.style.width = `${hit.w + 4}px`
            button.style.height = `${hit.h + 4}px`
          }
        }
      }
    }))
    return (
      <div data-hotel-bubbles="">
        {exchanges.map((exchange) => (
          <button
            key={exchange.id}
            type="button"
            hidden
            data-hotel-bubble=""
            aria-label={labelFor(exchange)}
            ref={(element) => {
              if (element) {
                buttons.current.set(exchange.id, element)
              } else {
                buttons.current.delete(exchange.id)
              }
            }}
            onClick={() => onSelect(exchange.id)}
          />
        ))}
      </div>
    )
  }
)
