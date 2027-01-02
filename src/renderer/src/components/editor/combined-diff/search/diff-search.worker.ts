import { searchSection } from './search-section'
import type { SectionRequest } from './diff-search-types'

self.onmessage = (event: MessageEvent<SectionRequest>) => {
  self.postMessage(searchSection(event.data))
}
