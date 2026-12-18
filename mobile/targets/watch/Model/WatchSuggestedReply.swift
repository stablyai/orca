import Foundation

struct WatchSuggestedItemReply: Codable, Equatable, Sendable {
  let askId: String
  let optionId: String
}

struct WatchSuggestedAsk: Codable, Equatable, Sendable {
  struct Option: Codable, Equatable, Sendable {
    let id: String
    let label: String
    let recommended: Bool?
  }

  struct Group: Codable, Equatable, Sendable {
    let question: String
    let options: [Option]
  }

  let id: String
  let groups: [Group]
}

struct WatchSuggestedReply: Equatable, Identifiable {
  enum Target: Equatable {
    case message(updatedAt: Int64)
    case item(WatchSuggestedItemReply)
    case permission(promptId: String, optionId: String, role: WatchOptionRole)
  }

  let id: String
  let label: String
  let target: Target
  var recommended = false

  static func groups(session: WatchSession, prompt: WatchPrompt?) -> [(question: String, choices: [Self])] {
    guard session.canSend else { return [] }
    if session.pendingPromptId != nil {
      guard let prompt, prompt.kind == "permission" else { return [] }
      let choices = prompt.options.filter { $0.role != .other }.map { option in
        Self(id: option.optionId, label: permissionLabel(option),
             target: .permission(promptId: prompt.promptId, optionId: option.optionId, role: option.role))
      }
      return choices.isEmpty ? [] : [(prompt.title, choices)]
    }
    guard session.status == .needsInput else { return [] }
    if let ask = session.suggestedAsk {
      return ask.groups.map { group in
        (group.question, group.options.map { option in
          Self(id: option.id, label: option.label,
               target: .item(.init(askId: ask.id, optionId: option.id)), recommended: option.recommended == true)
        })
      }
    }
    guard !session.key.contains("|item|") else { return [] }
    return [("", ["Yes", "No", "Continue", "Looks good"].map {
      Self(id: $0, label: $0, target: .message(updatedAt: session.updatedAt))
    })]
  }

  private static func permissionLabel(_ option: WatchPromptOption) -> String {
    if option.role == .approve { return "Allow once" }
    if option.role == .approveAlways && option.label.lowercased() == "always" { return "Always allow" }
    return option.label
  }
}

struct WatchSuggestionDelivery: Equatable {
  enum State: Equatable { case undoable, sending, sent, failed(String), undone }
  let commandId: String
  let choice: WatchSuggestedReply
  var state: State = .undoable

  mutating func undo(_ id: String) -> Bool {
    guard commandId == id, state == .undoable else { return false }
    state = .undone
    return true
  }

  mutating func begin(_ id: String) -> Bool {
    guard commandId == id, state == .undoable else { return false }
    state = .sending
    return true
  }
}
