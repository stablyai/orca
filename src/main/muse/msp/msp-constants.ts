export const MUSE_MSP_HANDLE_TRANSPORT = 'muse-msp' as const

export function isMuseMspOptionKey(key: string): boolean {
  return key === 'model' || key === 'effort'
}
