import { useLocalSearchParams } from 'expo-router'
import { CloudBotRunScreen } from '../../../src/cloud-bots/CloudBotRunScreen'

export default function CloudBotRunRoute() {
  const params = useLocalSearchParams<{ runId?: string }>()
  const runId = typeof params.runId === 'string' ? params.runId : ''
  return <CloudBotRunScreen key={runId} runId={runId} />
}
