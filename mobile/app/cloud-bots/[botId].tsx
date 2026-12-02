import { useLocalSearchParams } from 'expo-router'
import { CloudBotRunsScreen } from '../../src/cloud-bots/CloudBotRunsScreen'

export default function CloudBotRoute() {
  const params = useLocalSearchParams<{ botId?: string }>()
  const botId = typeof params.botId === 'string' ? params.botId : ''
  return <CloudBotRunsScreen key={botId} botId={botId} />
}
