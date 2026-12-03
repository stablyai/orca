// Drawing the office: a pre-rendered static layer (floor, walls, amenities) and, each frame, the
// residents, their desks, indicators and mail, depth-sorted, with screen-space pixel labels.
import type { HotelResident } from '../model/hotel-residents'
import type { HotelMailExchange } from '../model/hotel-mail'
import {
  assignAmenitySpots,
  hotelStrollSpot,
  type HotelOfficeLayout
} from '../model/hotel-office-layout'
import { diamond, drawSprite, fillPoly, isoToWorld } from './hotel-pixels'
import type { HotelMotion, HotelPlacement } from './hotel-motion'
import { drawHotelStatic, mailSlotTile } from './hotel-static-layer'
import { drawHotelLabels } from './hotel-scene-labels'
import {
  avatarSprite,
  awaySprite,
  bubbleSprite,
  envelopeSprite,
  lookFor,
  type HotelPose
} from './hotel-avatar-sprites'
import { chairSprite, deskSprite, HOTEL_COLORS } from './hotel-sprites'
import { drawDashedLine, drawFocusFrame, drawStateMarkers } from './hotel-scene-overlays'

export const HOTEL_FONT = '"Pixelify Sans", ui-monospace, monospace'
const MAIL_FLIGHT_MS = 1700
const TYPE_FRAME_MS = 260
/** Below this zoom residents also get fixed-size state markers. */
const SMALL_SCALE = 0.5
const MIN_HIT_PX = 10

export type HotelCamera = { scale: number; ox: number; oy: number }

export type HotelFrameInput = {
  layout: HotelOfficeLayout
  residents: readonly HotelResident[]
  exchanges: readonly HotelMailExchange[]
  camera: HotelCamera
  width: number
  height: number
  dpr: number
  now: number
  reducedMotion: boolean
  selectedKey: string | null
  hoveredKey: string | null
  /** The keyboard cursor's resident while the canvas has keyboard focus. */
  cursorKey: string | null
  /** Residents outside the filters/search are drawn dimmed; null means all match. */
  matches: ReadonlySet<string> | null
  motion: HotelMotion
}

/** A clickable thing on screen: a resident, or a live exchange's mail bubble. */
export type HotelHitBox = {
  kind: 'resident' | 'exchange'
  key: string
  x: number
  y: number
  w: number
  h: number
}

export type HotelFrameResult = {
  hitBoxes: HotelHitBox[]
  animating: boolean
  /** When a stroller next moves on without any other change; null when none will. */
  wakeAt: number | null
  /** Where idle residents are drawn: at an amenity seat, strolling at their station, or walking. */
  placements: { amenity: number; stroll: number; walking: number }
}

type Drawable = { depth: number; draw: () => void }

function poseFor(
  resident: HotelResident,
  at: HotelPlacement['at'],
  walking: boolean,
  now: number,
  reducedMotion: boolean
): HotelPose {
  if (walking) {
    return Math.floor(now / 180) % 2 === 0 ? 'walk-a' : 'walk-b'
  }
  if (at !== 'desk') {
    return at === 'lounge' || at === 'tv' ? 'lounge' : 'sip'
  }
  switch (resident.state) {
    case 'working':
      return reducedMotion
        ? 'type-a'
        : Math.floor(now / TYPE_FRAME_MS) % 2 === 0
          ? 'type-a'
          : 'type-b'
    case 'needs-you':
      return 'raise'
    case 'idle':
      return 'sip'
    case 'waiting-external':
    case 'unknown':
      return 'sit'
  }
}

export function drawHotelFrame(
  ctx: CanvasRenderingContext2D,
  input: HotelFrameInput
): HotelFrameResult {
  const { layout, camera, now, reducedMotion, matches } = input
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.imageSmoothingEnabled = false
  ctx.fillStyle = HOTEL_COLORS.void
  ctx.fillRect(0, 0, input.width * input.dpr, input.height * input.dpr)
  drawHotelStatic(ctx, layout, camera, input)
  const scale = camera.scale * input.dpr
  ctx.setTransform(scale, 0, 0, scale, camera.ox * input.dpr, camera.oy * input.dpr)

  const idleKeys = new Set(
    input.residents
      .filter((resident) => resident.state === 'idle' && resident.retainedSince === undefined)
      .map((resident) => resident.key)
  )
  const spots = assignAmenitySpots([...idleKeys], layout.amenities)
  let wakeAt: number | null = null
  const placements = { amenity: 0, stroll: 0, walking: 0 }
  const drawables: Drawable[] = []
  const heads = new Map<string, { x: number; y: number }>()
  const hitBoxes: HotelHitBox[] = []
  const present = new Set<string>()
  let animating = !reducedMotion && input.motion.isMoving(now)

  for (const resident of input.residents) {
    const station = layout.stations.get(resident.key)
    if (!station) {
      continue
    }
    present.add(resident.key)
    const desk = isoToWorld(station.tx + 0.5, station.ty + 0.5)
    const spot = spots.get(resident.key)
    let target: HotelPlacement = { ...desk, at: 'desk' }
    if (spot) {
      target = { ...isoToWorld(spot.tx + 0.5, spot.ty + 0.5), at: spot.kind }
    } else if (idleKeys.has(resident.key)) {
      const stroll = hotelStrollSpot(station, now, reducedMotion)
      target = { ...isoToWorld(stroll.tx, stroll.ty), at: 'stroll' }
      if (stroll.nextAt !== null && (wakeAt === null || stroll.nextAt < wakeAt)) {
        wakeAt = stroll.nextAt
      }
    }
    const placed = input.motion.place(resident.key, target, now, !reducedMotion)
    if (placed.walking) {
      // A walk that starts in this frame needs the frames after it too.
      animating = true
      placements.walking += 1
    } else if (placed.at === 'stroll') {
      placements.stroll += 1
    } else if (placed.at !== 'desk') {
      placements.amenity += 1
    }
    const pose = poseFor(resident, placed.at, placed.walking, now, reducedMotion)
    const dim = matches !== null && !matches.has(resident.key)
    const faded = resident.state === 'unknown'
    const away = resident.retainedSince !== undefined
    const look = lookFor(
      resident.key,
      resident.bot?.color ?? (resident.bot ? '#b3dbf4' : undefined),
      resident.kind === 'subagent'
    )
    const sprite = avatarSprite(look, pose, faded)
    const seatedAtDesk = !placed.walking && placed.at === 'desk'
    const ax = placed.x
    const ay = placed.y + (seatedAtDesk ? -1 : 0)
    const headY = ay - sprite.oy + 4
    heads.set(resident.key, { x: ax, y: headY })
    const alpha = (dim ? 0.22 : 1) * (away ? 0.55 : 1)
    // The desk always stays at the station, even while its owner is at an amenity.
    const deskLit =
      resident.state === 'working' ? 'working' : resident.state === 'unknown' ? 'off' : 'on'
    drawables.push({
      depth: desk.y - 2,
      draw: () => {
        ctx.globalAlpha = dim ? 0.3 : 1
        drawSprite(ctx, chairSprite(), desk.x, desk.y + 2)
        ctx.globalAlpha = 1
      }
    })
    drawables.push({
      depth: desk.y + 0.5,
      draw: () => {
        ctx.globalAlpha = dim ? 0.3 : 1
        drawSprite(ctx, deskSprite(deskLit), desk.x, desk.y - 4)
        ctx.globalAlpha = 1
      }
    })
    const selected = input.selectedKey === resident.key
    const hovered = input.hoveredKey === resident.key
    drawables.push({
      depth: ay,
      draw: () => {
        if (selected || hovered) {
          fillPoly(ctx, diamond(ax, ay - 5, 22, 11), selected ? '#ffe27a' : '#ffffff')
          fillPoly(ctx, diamond(ax, ay - 4, 18, 9), HOTEL_COLORS.void)
        }
        if (!seatedAtDesk) {
          ctx.globalAlpha = 0.25 * alpha
          fillPoly(ctx, diamond(ax, ay - 3, 14, 6), HOTEL_COLORS.outline)
        }
        ctx.globalAlpha = alpha
        drawSprite(ctx, sprite, ax, ay)
        ctx.globalAlpha = 1
      }
    })
    // Indicators sit above everything at that spot.
    const bubbleKind =
      resident.state === 'needs-you' ||
      resident.state === 'waiting-external' ||
      resident.state === 'unknown'
        ? resident.state
        : null
    if (bubbleKind || away) {
      const bob =
        bubbleKind === 'needs-you' && !reducedMotion ? Math.round(Math.sin(now / 220) * 1.5) : 0
      if (bubbleKind === 'needs-you' && !reducedMotion) {
        animating = true
      }
      drawables.push({
        depth: ay + 1000,
        draw: () => {
          ctx.globalAlpha = dim ? 0.3 : 1
          if (bubbleKind) {
            drawSprite(ctx, bubbleSprite(bubbleKind), ax + 7, headY - 6 + bob)
          }
          if (away) {
            drawSprite(ctx, awaySprite(), ax - 12, headY - 2)
          }
          ctx.globalAlpha = 1
        }
      })
    }
    // Never smaller than a fingertip-sized target, however far the view is zoomed out.
    const hitW = Math.max(MIN_HIT_PX, sprite.canvas.width * camera.scale)
    const hitH = Math.max(MIN_HIT_PX, sprite.canvas.height * camera.scale)
    hitBoxes.push({
      kind: 'resident',
      key: resident.key,
      x: (ax - sprite.ox + sprite.canvas.width / 2) * camera.scale + camera.ox - hitW / 2,
      y: (ay - sprite.oy + sprite.canvas.height / 2) * camera.scale + camera.oy - hitH / 2,
      w: hitW,
      h: hitH
    })
    if (resident.state === 'working' && !reducedMotion) {
      animating = true
    }
  }
  input.motion.prune(present)
  drawables.sort((a, b) => a.depth - b.depth)
  for (const drawable of drawables) {
    drawable.draw()
  }
  const cursorBox = hitBoxes.find((box) => box.key === input.cursorKey)
  if (camera.scale < SMALL_SCALE || cursorBox) {
    if (camera.scale < SMALL_SCALE) {
      drawStateMarkers(ctx, input, heads)
    }
    if (cursorBox) {
      drawFocusFrame(ctx, cursorBox, input.dpr)
    }
    ctx.setTransform(
      camera.scale * input.dpr,
      0,
      0,
      camera.scale * input.dpr,
      camera.ox * input.dpr,
      camera.oy * input.dpr
    )
  }

  // Mail: each live exchange flies between its parties; parties not in the Hotel use the mail slot.
  const slot = isoToWorld(mailSlotTile(layout).tx, mailSlotTile(layout).ty)
  const slotPoint = { x: slot.x, y: slot.y - 22 }
  // Each exchange's clickable bubble sits still midway between its parties.
  const bubbles = new Map<string, { x: number; y: number }>()
  for (const exchange of input.exchanges) {
    const from = (exchange.from.residentKey && heads.get(exchange.from.residentKey)) || slotPoint
    const to = (exchange.to.residentKey && heads.get(exchange.to.residentKey)) || slotPoint
    bubbles.set(exchange.id, { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 - 8 })
    const dim =
      matches !== null &&
      !(exchange.from.residentKey && matches.has(exchange.from.residentKey)) &&
      !(exchange.to.residentKey && matches.has(exchange.to.residentKey))
    ctx.globalAlpha = dim ? 0.25 : 1
    if (reducedMotion) {
      // Still: the path alone; the bubble drawn with the labels marks it.
      drawDashedLine(ctx, from, to)
    } else {
      animating = true
      const progress = ((now - exchange.firstSeenAt) % MAIL_FLIGHT_MS) / MAIL_FLIGHT_MS
      const arc = Math.sin(progress * Math.PI) * 26
      drawSprite(
        ctx,
        envelopeSprite(),
        from.x + (to.x - from.x) * progress,
        from.y + (to.y - from.y) * progress - arc
      )
    }
    ctx.globalAlpha = 1
  }

  // Bubbles are drawn over residents, so they are hit first.
  const bubbleHits = drawHotelLabels(ctx, input, heads, bubbles)
  return { hitBoxes: [...bubbleHits, ...hitBoxes], animating, wakeAt, placements }
}
