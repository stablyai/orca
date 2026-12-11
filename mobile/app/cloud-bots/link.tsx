import { useLocalSearchParams } from 'expo-router'
import { CloudBotRunLinkScreen } from '../../src/cloud-bots/CloudBotRunLinkScreen'
import { runLinkTokenOf } from '../../src/cloud-bots/cloud-bots-run-link'

// orca://cloud-bots/link?t=<token>. A static route, so the link never falls into cloud-bots/[botId].
export default function CloudBotRunLinkRoute() {
  const params = useLocalSearchParams<{ t?: string | string[] }>()
  const token = runLinkTokenOf(params.t)
  return <CloudBotRunLinkScreen key={token ?? ''} token={token} />
}
