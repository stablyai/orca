import LocalAuthentication

public enum BiometricApprovalProfile {
    public static func context() throws -> LAContext {
        let context = LAContext()
        context.touchIDAuthenticationAllowableReuseDuration = 0
        context.localizedFallbackTitle = ""
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error),
              context.biometryType == .touchID || context.biometryType == .faceID else {
            context.invalidate()
            throw PrivilegedCUAError.operatorPresenceUnavailable
        }
        return context
    }
}
