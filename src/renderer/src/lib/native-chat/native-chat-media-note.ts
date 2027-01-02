export type NativeChatNoteMark =
  | { kind: 'pin'; x: number; y: number }
  | { kind: 'box'; x: number; y: number; width: number; height: number }

export type NativeChatMediaNote = {
  id: string
  /** 1-based; continues after marks already drawn into a sent copy. */
  number: number
  text: string
  mark: NativeChatNoteMark
  /** Seconds into a video; absent for an image. */
  time?: number
}
