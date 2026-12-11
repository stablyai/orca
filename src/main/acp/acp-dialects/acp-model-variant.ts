/** Session model ids that encode a selectable variant and effort, such as TRAE's Standard/Max rows. */
export type AcpModelVariant = {
  parse(modelId: string): { model: string; max: boolean; effort?: string } | null
  compose(model: string, max: boolean, effort?: string): string
}
