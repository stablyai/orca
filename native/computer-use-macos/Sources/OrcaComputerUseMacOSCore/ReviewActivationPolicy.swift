public enum ReviewActivationPolicy {
    public static func invalidates(isOwnProcess: Bool, authenticating: Bool, bundle: String?, appleSigned: Bool) -> Bool {
        if isOwnProcess { return false }
        return !(authenticating && appleSigned && SensitiveSurfacePolicy.isSystemAuthentication(bundle: bundle))
    }
}
