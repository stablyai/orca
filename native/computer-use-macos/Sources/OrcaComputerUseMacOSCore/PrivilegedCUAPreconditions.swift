public struct PrivilegedCUAPreconditions {
    public let reviewVisible: Bool
    public let reviewFocused: Bool
    public let sessionLocked: Bool
    public let focusChanged: Bool
    public let hasSheet: Bool
    public let hasSystemAuthentication: Bool

    public init(reviewVisible: Bool, reviewFocused: Bool, sessionLocked: Bool, focusChanged: Bool, hasSheet: Bool, hasSystemAuthentication: Bool) {
        self.reviewVisible = reviewVisible; self.reviewFocused = reviewFocused; self.sessionLocked = sessionLocked
        self.focusChanged = focusChanged; self.hasSheet = hasSheet; self.hasSystemAuthentication = hasSystemAuthentication
    }

    public func check() throws {
        guard reviewVisible, reviewFocused, !sessionLocked, !focusChanged, !hasSheet, !hasSystemAuthentication else {
            throw PrivilegedCUAError.targetChanged
        }
    }
}
