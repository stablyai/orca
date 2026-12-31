import { usePageGeometry } from './reserved-regions.web'

export function useDirectionPadAvailable(): boolean {
  return usePageGeometry().directionPadAvailable === true
}
