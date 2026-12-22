import {
  STRUCTURED_CLONE_MAX_DEPTH,
  STRUCTURED_CLONE_MAX_OBJECTS,
  type StructuredCloneRefusal
} from '../../../shared/plugins/frames/plugin-panel-message-budget'

export function panelRefusalReason(reason: StructuredCloneRefusal | null): string | null {
  switch (reason) {
    case 'objects':
      return `has more than ${STRUCTURED_CLONE_MAX_OBJECTS.toLocaleString('en-US')} objects`
    case 'depth':
      return `exceeds ${STRUCTURED_CLONE_MAX_DEPTH} levels of nesting`
    case 'unsupported':
      return 'contains an unsupported value'
    case 'bytes':
    case null:
      return null
  }
}
