import type { Rectangle, Screen } from 'electron'
import {
  isAgentPopupDisplayId,
  type AgentPopupDisplayChoice,
  type AgentPopupPosition
} from '../../shared/notifications/agent-popup'

export function resolveAgentPopupDisplay(
  screen: Pick<Screen, 'getPrimaryDisplay' | 'getAllDisplays' | 'getDisplayMatching'>,
  choice: AgentPopupDisplayChoice,
  anchor?: Rectangle
) {
  if (choice === 'window' && anchor) {
    return screen.getDisplayMatching(anchor)
  }
  // 모니터 목록 순서가 달라져도 저장된 ID와 일치하는 화면만 사용한다.
  if (isAgentPopupDisplayId(choice)) {
    return screen.getAllDisplays().find(({ id }) => id === choice) ?? screen.getPrimaryDisplay()
  }
  return screen.getPrimaryDisplay()
}

export function agentPopupBounds(
  area: Rectangle,
  position: AgentPopupPosition,
  height: number
): Rectangle {
  // 작업 표시줄을 제외한 논리 좌표에 배율을 다시 곱하지 않는다.
  const w = Math.min(388, area.width)
  const h = Math.min(height, area.height)
  return {
    x: position.endsWith('left') ? area.x : area.x + area.width - w,
    y: position.startsWith('top') ? area.y : area.y + area.height - h,
    width: w,
    height: h
  }
}
