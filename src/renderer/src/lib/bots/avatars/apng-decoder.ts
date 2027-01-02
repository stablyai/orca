// Spec-compliant APNG chunk validator and streaming frame compositor.
import {
  BOT_AVATAR_ANIMATED_TOO_LARGE,
  PNG_SIGNATURE,
  chunkType,
  crc32,
  readU16Be,
  readU32Be
} from './apng-encoder'
import { decodeCompressedPngFrame, isValidPngBitDepth, type PngIhdr } from './png-frame-decode'

const MAX_APNG_DIMENSION = 4096
const MAX_APNG_PIXELS = 16 * 1024 * 1024
const MAX_APNG_DEFAULT_FRAMES = 256

type ApngHeader = {
  width: number
  height: number
  numFrames: number
  numPlays: number
}

type ApngFrameControl = {
  width: number
  height: number
  xOffset: number
  yOffset: number
  delayCs: number
  disposeOp: number
  blendOp: number
}

type ApngDecoderState = {
  ihdr: PngIhdr | null
  plte: Uint8Array | null
  trns: Uint8Array | null
  actl: { numFrames: number; numPlays: number } | null
  headerNotified: boolean
  canvas: Uint8Array | null
  previousCanvas: Uint8Array | null
  expectedSeq: number
  sawIdat: boolean
  idatClosed: boolean
  sawIend: boolean
  decodedFrames: number
  currentFctl: ApngFrameControl | null
  currentChunks: Uint8Array[]
  currentKind: 'none' | 'idat' | 'fdat'
}

type DecodeApngOptions = {
  maxFrames?: number
  onHeader?: (header: ApngHeader) => void
  onFrame: (rgba: Uint8Array, delayCs: number, frameIndex: number) => void
}

function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PNG_SIGNATURE.byteLength) {
    return false
  }
  for (let i = 0; i < PNG_SIGNATURE.byteLength; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      return false
    }
  }
  return true
}

/** True when a PNG carries an `acTL` chunk before `IDAT` declaring multi-frame animation (or malformed `acTL`). */
export function hasApngAnimationControl(bytes: Uint8Array): boolean {
  if (!hasPngSignature(bytes)) {
    return false
  }
  let offset = 8
  while (offset + 12 <= bytes.byteLength) {
    const length = readU32Be(bytes, offset)
    const end = offset + 12 + length
    if (length > 0x7fffffff || end > bytes.byteLength) {
      return false
    }
    const type = chunkType(bytes, offset + 4)
    if (type === 'acTL') {
      return length !== 8 || readU32Be(bytes, offset + 8) !== 1
    }
    if (type === 'IDAT' || type === 'IEND') {
      return false
    }
    offset = end
  }
  return false
}

function clearCanvasRect(
  canvas: Uint8Array,
  canvasWidth: number,
  x: number,
  y: number,
  width: number,
  height: number
): void {
  for (let row = 0; row < height; row += 1) {
    const start = ((y + row) * canvasWidth + x) * 4
    canvas.fill(0, start, start + width * 4)
  }
}

function compositeFrame(
  canvas: Uint8Array,
  canvasWidth: number,
  frameRgba: Uint8Array,
  fctl: ApngFrameControl
): void {
  for (let row = 0; row < fctl.height; row += 1) {
    const srcRow = row * fctl.width * 4
    const dstRow = ((fctl.yOffset + row) * canvasWidth + fctl.xOffset) * 4
    if (fctl.blendOp === 0) {
      canvas.set(frameRgba.subarray(srcRow, srcRow + fctl.width * 4), dstRow)
      continue
    }
    for (let col = 0; col < fctl.width; col += 1) {
      const si = srcRow + col * 4
      const di = dstRow + col * 4
      const sa = frameRgba[si + 3]!
      if (sa === 0) {
        continue
      }
      if (sa === 255) {
        canvas[di] = frameRgba[si]!
        canvas[di + 1] = frameRgba[si + 1]!
        canvas[di + 2] = frameRgba[si + 2]!
        canvas[di + 3] = 255
        continue
      }
      const da = canvas[di + 3]!
      const invSa = 255 - sa
      const outA = sa * 255 + da * invSa
      if (outA === 0) {
        canvas.fill(0, di, di + 4)
        continue
      }
      canvas[di] = Math.round((frameRgba[si]! * sa * 255 + canvas[di]! * da * invSa) / outA)
      canvas[di + 1] = Math.round(
        (frameRgba[si + 1]! * sa * 255 + canvas[di + 1]! * da * invSa) / outA
      )
      canvas[di + 2] = Math.round(
        (frameRgba[si + 2]! * sa * 255 + canvas[di + 2]! * da * invSa) / outA
      )
      canvas[di + 3] = Math.round(outA / 255)
    }
  }
}

function parseIhdrChunk(payload: Uint8Array): PngIhdr {
  if (payload.byteLength !== 13) {
    throw new Error('bot_avatar_invalid')
  }
  const width = readU32Be(payload, 0)
  const height = readU32Be(payload, 4)
  const bitDepth = payload[8]!
  const colorType = payload[9]!
  const compression = payload[10]!
  const filter = payload[11]!
  const interlace = payload[12]!
  if (
    width === 0 ||
    height === 0 ||
    width > MAX_APNG_DIMENSION ||
    height > MAX_APNG_DIMENSION ||
    width * height > MAX_APNG_PIXELS ||
    !isValidPngBitDepth(colorType, bitDepth) ||
    compression !== 0 ||
    filter !== 0 ||
    (interlace !== 0 && interlace !== 1)
  ) {
    throw new Error('bot_avatar_invalid')
  }
  return { width, height, bitDepth, colorType, interlace }
}

function parseActlChunk(
  payload: Uint8Array,
  maxFrames: number
): { numFrames: number; numPlays: number } {
  if (payload.byteLength !== 8) {
    throw new Error('bot_avatar_invalid')
  }
  const numFrames = readU32Be(payload, 0)
  const numPlays = readU32Be(payload, 4)
  if (numFrames < 2) {
    throw new Error('bot_avatar_invalid')
  }
  if (numFrames > maxFrames) {
    throw new Error(BOT_AVATAR_ANIMATED_TOO_LARGE)
  }
  return { numFrames, numPlays }
}

function parseTrnsChunk(payload: Uint8Array, ihdr: PngIhdr, plte: Uint8Array | null): Uint8Array {
  const len = payload.byteLength
  const validPalette =
    ihdr.colorType === 3 && plte !== null && len > 0 && len <= plte.byteLength / 3
  const validGray = ihdr.colorType === 0 && len === 2
  const validRgb = ihdr.colorType === 2 && len === 6
  if (!validPalette && !validGray && !validRgb) {
    throw new Error('bot_avatar_invalid')
  }
  return payload
}

function parseFctlChunk(
  payload: Uint8Array,
  ihdr: PngIhdr,
  expectedSeq: number,
  sawIdat: boolean
): ApngFrameControl {
  if (payload.byteLength !== 26 || readU32Be(payload, 0) !== expectedSeq) {
    throw new Error('bot_avatar_invalid')
  }
  const width = readU32Be(payload, 4)
  const height = readU32Be(payload, 8)
  const xOffset = readU32Be(payload, 12)
  const yOffset = readU32Be(payload, 16)
  const delayNum = readU16Be(payload, 20)
  const delayDen = readU16Be(payload, 22)
  const disposeOp = payload[24]!
  const blendOp = payload[25]!
  if (
    width === 0 ||
    height === 0 ||
    xOffset + width > ihdr.width ||
    yOffset + height > ihdr.height ||
    disposeOp > 2 ||
    blendOp > 1
  ) {
    throw new Error('bot_avatar_invalid')
  }
  if (
    !sawIdat &&
    (xOffset !== 0 || yOffset !== 0 || width !== ihdr.width || height !== ihdr.height)
  ) {
    throw new Error('bot_avatar_invalid')
  }
  const effectiveDen = delayDen === 0 ? 100 : delayDen
  const delayCs =
    delayNum === 0 ? 1 : Math.min(0xffff, Math.max(1, Math.round((delayNum * 100) / effectiveDen)))
  return { width, height, xOffset, yOffset, delayCs, disposeOp, blendOp }
}

function flushPendingFrame(state: ApngDecoderState, options: DecodeApngOptions): void {
  if (state.currentKind === 'none') {
    return
  }
  const { ihdr, actl } = state
  if (!ihdr || !actl) {
    throw new Error('bot_avatar_invalid')
  }
  if (!state.headerNotified) {
    state.headerNotified = true
    options.onHeader?.({
      width: ihdr.width,
      height: ihdr.height,
      numFrames: actl.numFrames,
      numPlays: actl.numPlays
    })
  }
  state.canvas ??= new Uint8Array(ihdr.width * ihdr.height * 4)
  const targetCanvas = state.canvas

  if (state.currentKind === 'idat' && !state.currentFctl) {
    // Default static fallback image (not part of animation); still validate zlib + scanlines.
    decodeCompressedPngFrame({
      chunks: state.currentChunks,
      width: ihdr.width,
      height: ihdr.height,
      ihdr,
      plte: state.plte,
      trns: state.trns
    })
    state.currentChunks = []
    state.currentKind = 'none'
    return
  }

  const fctl = state.currentFctl
  if (!fctl || state.decodedFrames >= actl.numFrames) {
    throw new Error('bot_avatar_invalid')
  }
  const frameRgba = decodeCompressedPngFrame({
    chunks: state.currentChunks,
    width: fctl.width,
    height: fctl.height,
    ihdr,
    plte: state.plte,
    trns: state.trns
  })
  const isFirstFrame = state.decodedFrames === 0
  if (fctl.disposeOp === 2 && !isFirstFrame) {
    state.previousCanvas ??= new Uint8Array(targetCanvas.byteLength)
    state.previousCanvas.set(targetCanvas)
  }
  compositeFrame(targetCanvas, ihdr.width, frameRgba, fctl)
  options.onFrame(targetCanvas, fctl.delayCs, state.decodedFrames)
  state.decodedFrames += 1

  if (fctl.disposeOp === 1 || (fctl.disposeOp === 2 && isFirstFrame)) {
    clearCanvasRect(targetCanvas, ihdr.width, fctl.xOffset, fctl.yOffset, fctl.width, fctl.height)
  } else if (fctl.disposeOp === 2 && state.previousCanvas) {
    targetCanvas.set(state.previousCanvas)
  }
  state.currentFctl = null
  state.currentChunks = []
  state.currentKind = 'none'
}

function handleApngChunk(
  type: string,
  payload: Uint8Array,
  state: ApngDecoderState,
  maxFrames: number,
  options: DecodeApngOptions
): boolean {
  const ihdr = state.ihdr
  if (!ihdr) {
    if (type !== 'IHDR') {
      throw new Error('bot_avatar_invalid')
    }
    state.ihdr = parseIhdrChunk(payload)
    return false
  }
  if (type !== 'IDAT' && state.currentKind === 'idat') {
    state.idatClosed = true
    flushPendingFrame(state, options)
  }
  if (type === 'acTL') {
    if (state.actl || state.sawIdat) {
      throw new Error('bot_avatar_invalid')
    }
    state.actl = parseActlChunk(payload, maxFrames)
  } else if (type === 'PLTE') {
    const len = payload.byteLength
    if (state.sawIdat || state.plte || len < 3 || len > 768 || len % 3 !== 0) {
      throw new Error('bot_avatar_invalid')
    }
    state.plte = payload
  } else if (type === 'tRNS') {
    if (state.sawIdat || state.trns) {
      throw new Error('bot_avatar_invalid')
    }
    state.trns = parseTrnsChunk(payload, ihdr, state.plte)
  } else if (type === 'fcTL') {
    if (!state.actl) {
      throw new Error('bot_avatar_invalid')
    }
    if (state.currentKind === 'fdat') {
      flushPendingFrame(state, options)
    } else if (state.currentFctl) {
      throw new Error('bot_avatar_invalid')
    }
    state.currentFctl = parseFctlChunk(payload, ihdr, state.expectedSeq++, state.sawIdat)
  } else if (type === 'IDAT') {
    if (state.idatClosed || !state.actl || (ihdr.colorType === 3 && !state.plte)) {
      throw new Error('bot_avatar_invalid')
    }
    state.sawIdat = true
    state.currentKind = 'idat'
    state.currentChunks.push(payload)
  } else if (type === 'fdAT') {
    if (
      !state.sawIdat ||
      !state.actl ||
      !state.currentFctl ||
      payload.byteLength < 4 ||
      (ihdr.colorType === 3 && !state.plte) ||
      readU32Be(payload, 0) !== state.expectedSeq++
    ) {
      throw new Error('bot_avatar_invalid')
    }
    state.currentKind = 'fdat'
    state.currentChunks.push(payload.subarray(4))
  } else if (type === 'IEND') {
    if (payload.byteLength !== 0) {
      throw new Error('bot_avatar_invalid')
    }
    flushPendingFrame(state, options)
    state.sawIend = true
    return true
  }
  return false
}

/**
 * Validates every chunk (CRC32, sequence numbers, bounds, zlib streams, scanlines, frame count)
 * and streams composited full-canvas RGBA frames to `options.onFrame`.
 */
export function decodeApngFrames(bytes: Uint8Array, options: DecodeApngOptions): ApngHeader {
  if (!hasPngSignature(bytes)) {
    throw new Error('bot_avatar_invalid')
  }
  const maxFrames = options.maxFrames ?? MAX_APNG_DEFAULT_FRAMES
  const state: ApngDecoderState = {
    ihdr: null,
    plte: null,
    trns: null,
    actl: null,
    headerNotified: false,
    canvas: null,
    previousCanvas: null,
    expectedSeq: 0,
    sawIdat: false,
    idatClosed: false,
    sawIend: false,
    decodedFrames: 0,
    currentFctl: null,
    currentChunks: [],
    currentKind: 'none'
  }

  let offset = 8
  while (offset + 12 <= bytes.byteLength) {
    const length = readU32Be(bytes, offset)
    const end = offset + 12 + length
    if (length > 0x7fffffff || end > bytes.byteLength) {
      throw new Error('bot_avatar_invalid')
    }
    const type = chunkType(bytes, offset + 4)
    const expectedCrc = readU32Be(bytes, offset + 8 + length)
    if (crc32(bytes.subarray(offset + 4, offset + 8 + length)) !== expectedCrc) {
      throw new Error('bot_avatar_invalid')
    }
    const payload = bytes.subarray(offset + 8, offset + 8 + length)
    offset = end
    if (handleApngChunk(type, payload, state, maxFrames, options)) {
      break
    }
  }

  if (
    !state.ihdr ||
    !state.actl ||
    !state.sawIdat ||
    !state.sawIend ||
    state.currentFctl !== null ||
    state.decodedFrames !== state.actl.numFrames
  ) {
    throw new Error('bot_avatar_invalid')
  }
  return {
    width: state.ihdr.width,
    height: state.ihdr.height,
    numFrames: state.actl.numFrames,
    numPlays: state.actl.numPlays
  }
}
