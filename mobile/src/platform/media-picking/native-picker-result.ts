export type PickedAsset = {
  readonly uri: string
  readonly mimeType?: string | null
  readonly width?: number
  readonly height?: number
  readonly name?: string | null
  readonly fileName?: string | null
}

export type PickerResult = {
  readonly canceled: boolean
  readonly assets?: readonly PickedAsset[] | null
}
