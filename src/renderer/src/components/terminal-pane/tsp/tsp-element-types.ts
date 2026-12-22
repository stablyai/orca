import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'

export type TspElementComponent = (props: { node: TspDocNode }) => React.ReactNode

/** Kind name → component; the union of these maps is also the `kinds` list Orca advertises in its hello reply. */
export type TspElementMap = Readonly<Record<string, TspElementComponent>>
