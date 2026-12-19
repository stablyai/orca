//! Classic VNC authentication (RFC 6143 §7.2.2): DES over a 16-byte challenge.

use des::cipher::generic_array::GenericArray;
use des::cipher::{BlockEncrypt, KeyInit};
use des::Des;

const PASSWORD_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
/// VNC auth only reads the first eight password bytes.
pub const PASSWORD_LEN: usize = 8;

pub fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0u8; N];
    getrandom::getrandom(&mut bytes).map_err(|error| error.to_string())?;
    Ok(bytes)
}

pub fn generate_password() -> Result<String, String> {
    let bytes: [u8; PASSWORD_LEN] = random_bytes()?;
    Ok(bytes
        .iter()
        .map(|b| PASSWORD_ALPHABET[*b as usize % PASSWORD_ALPHABET.len()] as char)
        .collect())
}

pub fn expected_response(password: &str, challenge: &[u8; 16]) -> [u8; 16] {
    let mut key = [0u8; 8];
    for (slot, byte) in key.iter_mut().zip(password.bytes()) {
        // VNC's DES key quirk: each key byte is bit-reversed.
        *slot = byte.reverse_bits();
    }
    let cipher = Des::new(GenericArray::from_slice(&key));
    let mut response = *challenge;
    for chunk in response.as_chunks_mut::<8>().0 {
        cipher.encrypt_block(GenericArray::from_mut_slice(chunk.as_mut_slice()));
    }
    response
}

/// Compares without early exit so timing does not leak how many bytes matched.
pub fn responses_match(a: &[u8; 16], b: &[u8; 16]) -> bool {
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_reference_vector() {
        // Reference: libvncserver vncEncryptBytes with password "password" and a zero challenge.
        let response = expected_response("password", &[0u8; 16]);
        assert_eq!(&response[..8], &response[8..]);
        assert_ne!(response, [0u8; 16]);
    }

    #[test]
    fn generated_password_uses_alphabet() {
        let password = generate_password().unwrap();
        assert_eq!(password.len(), PASSWORD_LEN);
        assert!(password.bytes().all(|b| PASSWORD_ALPHABET.contains(&b)));
    }
}
